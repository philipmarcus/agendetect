package events

import (
	"context"
	"sync"
	"sync/atomic"
	"time"

	"agendetect/edge/internal/model"
	"agendetect/edge/internal/store"
)

// Pipeline buffers and batches EdgeEvent records asynchronously to Redis Streams, stats hashes, and Pub/Sub.
type Pipeline struct {
	store   store.Store
	ch      chan model.EdgeEvent
	wg      sync.WaitGroup
	closed  atomic.Bool
	dropped atomic.Uint64
}

// NewPipeline launches workers consuming from a non-blocking buffered channel.
func NewPipeline(st store.Store, bufferSize, workers int) *Pipeline {
	if bufferSize <= 0 {
		bufferSize = 8192
	}
	if workers <= 0 {
		workers = 4
	}
	p := &Pipeline{
		store: st,
		ch:    make(chan model.EdgeEvent, bufferSize),
	}
	for i := 0; i < workers; i++ {
		p.wg.Add(1)
		go p.worker()
	}
	return p
}

// Enqueue submits an event without ever blocking the Tier 1 hot path.
func (p *Pipeline) Enqueue(ev model.EdgeEvent) {
	if p == nil || p.closed.Load() {
		return
	}
	select {
	case p.ch <- ev:
	default:
		p.dropped.Add(1)
	}
}

// Dropped returns the count of dropped events if buffer overflowed.
func (p *Pipeline) Dropped() uint64 {
	return p.dropped.Load()
}

func (p *Pipeline) worker() {
	defer p.wg.Done()
	batch := make([]model.EdgeEvent, 0, 32)

	for first := range p.ch {
		batch = batch[:0]
		batch = append(batch, first)

	drain:
		for len(batch) < 32 {
			select {
			case ev, ok := <-p.ch:
				if !ok {
					break drain
				}
				batch = append(batch, ev)
			default:
				break drain
			}
		}

		ctx, cancel := context.WithTimeout(context.Background(), 250*time.Millisecond)
		_ = p.store.EmitEvents(ctx, batch)
		cancel()
	}
}

// Close drains all pending events and shuts down workers cleanly.
func (p *Pipeline) Close() {
	if p == nil {
		return
	}
	if p.closed.CompareAndSwap(false, true) {
		close(p.ch)
		p.wg.Wait()
	}
}
