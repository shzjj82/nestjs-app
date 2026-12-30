const active = new Map<string, number>();

export function enterAgentSlot(accountId: string, max: number): boolean {
  const current = active.get(accountId) ?? 0;
  if (current >= max) {
    return false;
  }
  active.set(accountId, current + 1);
  return true;
}

export function leaveAgentSlot(accountId: string) {
  const current = active.get(accountId) ?? 0;
  if (current <= 1) {
    active.delete(accountId);
    return;
  }
  active.set(accountId, current - 1);
}
