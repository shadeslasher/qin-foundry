// Pure rules for the GM's Give unit / Move to… tools (see give-unit.mjs).
/** May the GM give this player one more unit? (pure) */
export function giveCheck({ command, ignoreCap, charge, budget, cost, hasCharacter }) {
  if (charge && !hasCharacter) return { ok: false, reason: "No character, so no budget to charge" };
  if (charge && budget < cost) return { ok: false, reason: `Not enough budget (${budget} of ${cost})` };
  if (!ignoreCap && command && command.used >= command.limit) return { ok: false, reason: `Command full (${command.used}/${command.limit})` };
  return { ok: true };
}
/** The ownership update that hands a unit to one player (every other player loses ownership). */
export function ownershipTo(actor, userId, users) {
  const upd = { [`ownership.${userId}`]: (globalThis.CONST?.DOCUMENT_OWNERSHIP_LEVELS?.OWNER ?? 3) };
  for (const id of Object.keys(actor.ownership ?? {})) if (id !== "default" && id !== userId && !users.get(id)?.isGM) upd[`ownership.${id}`] = 0;
  return upd;
}

