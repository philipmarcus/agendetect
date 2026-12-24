"""Async runner & CLI for the AgenDetect 4-Profile Synthetic Traffic Simulator."""

from __future__ import annotations

import argparse
import asyncio
from collections import Counter
from dataclasses import dataclass, field
import json
import logging
import os
from pathlib import Path
import signal
import sys
import time
from typing import Any

import httpx

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from simulator.profiles import SimulatedRequestSpec, TrafficProfileGenerator

logger = logging.getLogger("simulator.run")


@dataclass
class SimulationStats:
    http_sent: int = 0
    telemetry_sent: int = 0
    errors: int = 0
    by_profile: Counter[str] = field(default_factory=Counter)
    by_status: Counter[int] = field(default_factory=Counter)
    by_edge_class: Counter[str] = field(default_factory=Counter)
    by_edge_action: Counter[str] = field(default_factory=Counter)

    def to_dict(self) -> dict[str, Any]:
        return {
            "http_sent": self.http_sent,
            "telemetry_sent": self.telemetry_sent,
            "errors": self.errors,
            "by_profile": dict(self.by_profile),
            "by_status": {str(k): v for k, v in self.by_status.items()},
            "by_edge_class": dict(self.by_edge_class),
            "by_edge_action": dict(self.by_edge_action),
        }


def _extract_edge_session_id(
    resp: httpx.Response, fallback_sid: str
) -> str:
    hdr_sid = resp.headers.get("X-AgenDetect-Session", "").strip()
    if hdr_sid:
        return hdr_sid
    cookie_sid = resp.cookies.get("_ag_sid", "").strip()
    if cookie_sid:
        return cookie_sid
    return fallback_sid


class TrafficSimulatorRunner:
    """Executes 4-profile HTTP + telemetry traffic against EDGE_BASE_URL."""

    def __init__(
        self,
        base_url: str,
        generator: TrafficProfileGenerator,
        rps: float = 2.5,
        timeout_sec: float = 8.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.generator = generator
        self.rps = max(0.1, float(rps))
        self.timeout_sec = timeout_sec
        self.transport = transport
        self.stats = SimulationStats()
        self._running = True

    def stop(self) -> None:
        self._running = False

    async def wait_for_edge_health(
        self, client: httpx.AsyncClient, max_wait_sec: float = 25.0
    ) -> bool:
        deadline = time.monotonic() + max_wait_sec
        while self._running and time.monotonic() < deadline:
            try:
                resp = await client.get(f"{self.base_url}/_ag/health", timeout=3.0)
                if resp.status_code < 500:
                    logger.info(
                        "Edge health check ready at %s/_ag/health (HTTP %d)",
                        self.base_url,
                        resp.status_code,
                    )
                    return True
            except Exception:
                pass
            await asyncio.sleep(1.0)
        logger.warning(
            "Edge at %s did not pass health check within %.1fs; proceeding anyway",
            self.base_url,
            max_wait_sec,
        )
        return False

    async def execute_sequence(
        self,
        client: httpx.AsyncClient,
        specs: list[SimulatedRequestSpec],
        honor_delays: bool = True,
    ) -> None:
        """Execute a single request or correlated multi-step session sequence."""
        active_sid_override: str | None = None

        for spec in specs:
            if not self._running:
                break

            if honor_delays and spec.delay_before_ms > 0:
                await asyncio.sleep(spec.delay_before_ms / 1000.0)

            headers = dict(spec.headers)
            effective_sid = active_sid_override or spec.session_id
            headers["Cookie"] = f"_ag_sid={effective_sid}"

            try:
                resp = await client.request(
                    method=spec.method,
                    url=f"{self.base_url}{spec.path}",
                    headers=headers,
                )
                self.stats.http_sent += 1
                self.stats.by_profile[spec.profile] += 1
                self.stats.by_status[resp.status_code] += 1

                edge_cls = resp.headers.get("X-AgenDetect-Class", "")
                edge_act = resp.headers.get("X-AgenDetect-Action", "")
                if edge_cls:
                    self.stats.by_edge_class[edge_cls] += 1
                if edge_act:
                    self.stats.by_edge_action[edge_act] += 1

                resolved_sid = _extract_edge_session_id(resp, effective_sid)
                if resolved_sid:
                    active_sid_override = resolved_sid
            except Exception as exc:
                self.stats.errors += 1
                logger.debug(
                    "HTTP error on %s %s (%s): %s",
                    spec.method,
                    spec.path,
                    spec.profile,
                    exc,
                )
                continue

            if spec.telemetry_payload is not None:
                if honor_delays and spec.telemetry_delay_ms > 0:
                    await asyncio.sleep(spec.telemetry_delay_ms / 1000.0)

                beacon_body = dict(spec.telemetry_payload)
                beacon_body["session_id"] = active_sid_override or spec.session_id
                beacon_body["ts"] = int(time.time() * 1000)

                beacon_headers = {
                    k: v
                    for k, v in headers.items()
                    if k.startswith("X-Simulat")
                    or k in ("User-Agent", "Accept-Language", "Cookie")
                }
                beacon_headers["Content-Type"] = "application/json"

                try:
                    t_resp = await client.post(
                        f"{self.base_url}/_ag/telemetry",
                        headers=beacon_headers,
                        content=json.dumps(beacon_body, separators=(",", ":")),
                    )
                    self.stats.telemetry_sent += 1
                    self.stats.by_status[t_resp.status_code] += 1
                except Exception as exc:
                    self.stats.errors += 1
                    logger.debug("Telemetry POST error (%s): %s", spec.profile, exc)

    async def run_once(self, honor_delays: bool = True) -> SimulationStats:
        suite = self.generator.build_deterministic_once_suite()
        async with httpx.AsyncClient(
            timeout=self.timeout_sec,
            follow_redirects=False,
            transport=self.transport,
        ) as client:
            # Group contiguous specs sharing session_id so 3A sequences keep session correlation
            grouped: list[list[SimulatedRequestSpec]] = []
            for spec in suite:
                if (
                    grouped
                    and grouped[-1][-1].session_id == spec.session_id
                    and spec.profile.startswith("unverified_stealth")
                ):
                    grouped[-1].append(spec)
                else:
                    grouped.append([spec])

            for seq in grouped:
                await self.execute_sequence(client, seq, honor_delays=honor_delays)

        return self.stats

    async def run_burst(
        self, count: int, concurrency: int = 6, honor_delays: bool = False
    ) -> SimulationStats:
        sem = asyncio.Semaphore(max(1, concurrency))
        batches: list[list[SimulatedRequestSpec]] = []
        total_requests = 0
        while total_requests < count:
            seq = self.generator.build_step()
            remaining = count - total_requests
            if len(seq) > remaining:
                seq = seq[:remaining]
            batches.append(seq)
            total_requests += len(seq)

        async with httpx.AsyncClient(
            timeout=self.timeout_sec,
            follow_redirects=False,
            transport=self.transport,
        ) as client:

            async def _worker(seq: list[SimulatedRequestSpec]) -> None:
                async with sem:
                    await self.execute_sequence(client, seq, honor_delays=honor_delays)

            await asyncio.gather(*(_worker(b) for b in batches))

        return self.stats

    async def run_daemon(self) -> SimulationStats:
        logger.info(
            "Starting AgenDetect 4-Profile Traffic Simulator -> %s at %.2f req/s",
            self.base_url,
            self.rps,
        )
        background_tasks: set[asyncio.Task[None]] = set()
        last_report_ts = time.monotonic()

        async with httpx.AsyncClient(
            timeout=self.timeout_sec,
            follow_redirects=False,
            transport=self.transport,
        ) as client:
            await self.wait_for_edge_health(client)

            while self._running:
                step_start = time.monotonic()
                specs = self.generator.build_step()

                # Dispatch multi-step sequences asynchronously so 280-450ms 3A bursts don't block other traffic
                task = asyncio.create_task(
                    self.execute_sequence(client, specs, honor_delays=True)
                )
                background_tasks.add(task)
                task.add_done_callback(background_tasks.discard)

                # Scale inter-dispatch sleep by len(specs) to maintain target aggregate SIM_RPS
                target_sleep = max(0.05, len(specs) / self.rps)
                jittered_sleep = target_sleep * self.generator.rng.uniform(0.75, 1.25)
                elapsed = time.monotonic() - step_start
                await asyncio.sleep(max(0.02, jittered_sleep - elapsed))

                now = time.monotonic()
                if (now - last_report_ts) >= 15.0:
                    last_report_ts = now
                    logger.info(
                        "Traffic summary: http=%d telemetry=%d errors=%d profiles=%s actions=%s",
                        self.stats.http_sent,
                        self.stats.telemetry_sent,
                        self.stats.errors,
                        dict(self.stats.by_profile),
                        dict(self.stats.by_edge_action),
                    )

            if background_tasks:
                await asyncio.gather(*background_tasks, return_exceptions=True)

        return self.stats


def _make_dry_run_transport() -> httpx.MockTransport:
    def _handler(request: httpx.Request) -> httpx.Response:
        cookie_hdr = request.headers.get("Cookie", "")
        sid = "ses_dry_run"
        for part in cookie_hdr.split(";"):
            k, _, v = part.strip().partition("=")
            if k == "_ag_sid" and v:
                sid = v
                break
        if request.url.path == "/_ag/telemetry":
            return httpx.Response(
                202,
                json={"ok": True, "session_id": sid},
            )
        return httpx.Response(
            200,
            headers={
                "X-AgenDetect-Session": sid,
                "X-AgenDetect-Class": "human",
                "X-AgenDetect-Action": "ALLOW",
            },
            text="ok",
        )

    return httpx.MockTransport(_handler)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="AgenDetect 4-Profile Synthetic Traffic Simulator"
    )
    parser.add_argument(
        "--base-url",
        default=os.getenv("EDGE_BASE_URL", "http://edge:8080"),
        help="Target Edge base URL (default: EDGE_BASE_URL or http://edge:8080)",
    )
    parser.add_argument(
        "--rps",
        type=float,
        default=float(os.getenv("SIM_RPS", "2.5")),
        help="Target aggregate HTTP requests/sec in daemon mode (default: SIM_RPS or 2.5)",
    )
    parser.add_argument(
        "--once",
        action="store_true",
        help="Run a single deterministic suite across all 4 profiles and exit",
    )
    parser.add_argument(
        "--burst",
        type=int,
        default=0,
        metavar="N",
        help="Emit N weighted traffic requests in burst mode and exit",
    )
    parser.add_argument(
        "--concurrency",
        type=int,
        default=6,
        help="Max concurrent requests in --burst mode (default: 6)",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=None,
        help="Optional RNG seed for reproducible traffic sequences",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Execute against an in-memory mock transport without network I/O",
    )
    parser.add_argument(
        "--no-delays",
        action="store_true",
        help="Skip inter-request sleep delays during --once or --burst runs",
    )
    return parser.parse_args(argv)


async def _async_main(args: argparse.Namespace) -> int:
    generator = TrafficProfileGenerator(rng_seed=args.seed)
    transport = _make_dry_run_transport() if args.dry_run else None
    runner = TrafficSimulatorRunner(
        base_url=args.base_url,
        generator=generator,
        rps=args.rps,
        transport=transport,
    )

    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, runner.stop)
        except NotImplementedError:
            pass

    if args.once:
        stats = await runner.run_once(honor_delays=not args.no_delays)
        print(json.dumps(stats.to_dict(), indent=2))
        return 0

    if args.burst > 0:
        stats = await runner.run_burst(
            count=args.burst,
            concurrency=args.concurrency,
            honor_delays=not args.no_delays,
        )
        print(json.dumps(stats.to_dict(), indent=2))
        return 0

    await runner.run_daemon()
    return 0


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(
        level=os.getenv("LOG_LEVEL", "INFO").upper(),
        format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
    )
    args = parse_args(argv)
    return asyncio.run(_async_main(args))


if __name__ == "__main__":
    raise SystemExit(main())
