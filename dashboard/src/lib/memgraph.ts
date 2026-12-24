import neo4j, { type Driver } from 'neo4j-driver';

const MEMGRAPH_HOST = process.env.MEMGRAPH_HOST || '127.0.0.1';
const MEMGRAPH_PORT = process.env.MEMGRAPH_PORT || '7687';
const MEMGRAPH_USER = process.env.MEMGRAPH_USER || '';
const MEMGRAPH_PASSWORD = process.env.MEMGRAPH_PASSWORD || '';

declare global {
  // eslint-disable-next-line no-var
  var __agMemgraphDriver: Driver | undefined;
}

export function getMemgraphDriver(): Driver {
  if (!global.__agMemgraphDriver) {
    const uri = `bolt://${MEMGRAPH_HOST}:${MEMGRAPH_PORT}`;
    const auth =
      MEMGRAPH_USER || MEMGRAPH_PASSWORD
        ? neo4j.auth.basic(MEMGRAPH_USER, MEMGRAPH_PASSWORD)
        : undefined;

    global.__agMemgraphDriver = neo4j.driver(uri, auth, {
      disableLosslessIntegers: true,
      connectionTimeout: 1800,
      connectionAcquisitionTimeout: 2000,
      maxTransactionRetryTime: 1500,
    });
  }
  return global.__agMemgraphDriver;
}

export async function runCypher<T = Record<string, unknown>>(
  cypher: string,
  params: Record<string, unknown> = {}
): Promise<T[] | null> {
  const driver = getMemgraphDriver();
  const session = driver.session();
  try {
    const result = await Promise.race([
      session.run(cypher, params),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Memgraph query timeout')), 2200)
      ),
    ]);
    return result.records.map((rec) => rec.toObject() as T);
  } catch {
    return null;
  } finally {
    await session.close().catch(() => {});
  }
}
