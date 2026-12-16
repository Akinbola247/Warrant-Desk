/** A custodian node that is already running for this deployment. */
export interface DeployedNode {
  address: string;
  url: string;
}

export interface OfferedNode extends DeployedNode {
  /** Council seat this process was started for. The operator must seat the custodian there. */
  seat: number;
}

/**
 * Which running node this custodian should activate.
 * Custodians still waiting are in creation order. Addresses already taken are skipped.
 * The seat is the node's place in the deployment, because that process only acts for that seat.
 */
export function offerNode(orgId: string, waitingIds: string[], nodes: DeployedNode[], taken: ReadonlySet<string>): OfferedNode | null {
  const free = nodes.map((n, i) => ({ ...n, seat: i + 1 })).filter((n) => !taken.has(n.address));
  const index = waitingIds.indexOf(orgId);
  if (index < 0) return null;
  return free[index] ?? null;
}
