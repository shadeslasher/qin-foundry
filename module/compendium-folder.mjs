// Actors copied in from a compendium (dragged onto a scene or into the Actors tab)
// go into one Actors folder, "From Compendium", so they're easy to find and clear out.
// An actor dropped into a real world folder stays where it was dropped.

export const COMPENDIUM_FOLDER = "From Compendium";

/** True when the actor data came from a compendium. */
export function fromCompendium(data) {
  const src = data?._stats?.compendiumSource ?? data?.flags?.core?.sourceId ?? "";
  return typeof src === "string" && src.startsWith("Compendium.");
}

/** The folder id the new actor should get, or null to leave it alone. */
export function pickFolder(data, worldFolderIds, targetId) {
  if (!targetId || !fromCompendium(data)) return null;
  const f = data.folder?.id ?? data.folder ?? null;
  if (f && worldFolderIds.has(f)) return null;
  return targetId;
}

const findFolder = () => game.folders.find(f => f.type === "Actor" && f.name === COMPENDIUM_FOLDER && !f.folder);

async function ensureFolder() {
  if (!game.user.isGM || findFolder()) return;
  await Folder.create({ name: COMPENDIUM_FOLDER, type: "Actor", color: "#6b4f2a", sorting: "a" });
}

export function registerCompendiumFolder() {
  Hooks.once("ready", ensureFolder);
  Hooks.on("deleteFolder", (folder) => { if (folder.type === "Actor" && folder.name === COMPENDIUM_FOLDER) ensureFolder(); });
  Hooks.on("preCreateActor", (actor, data) => {
    const ids = new Set(game.folders.filter(f => f.type === "Actor").map(f => f.id));
    const folder = pickFolder({ ...data, _stats: data._stats ?? actor._stats }, ids, findFolder()?.id);
    if (folder) actor.updateSource({ folder });
  });
}
