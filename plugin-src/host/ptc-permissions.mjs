export async function ptcWorkInstalled(ctx) {
  try {
    if (ctx?.get?.('ptcWorkLibrary')?.version === 1) return true;
    const manager = ctx?.get?.('pluginManager') ?? ctx?.pluginManager;
    if (typeof manager?.listBundles !== 'function') return undefined;
    return (await manager.listBundles()).some(({ name, installed }) => name === 'dsh-ptcwork' && installed);
  } catch {
    return undefined;
  }
}

export function permitsToolSend(settings, { ptc = false, installed } = {}) {
  if (!ptc || installed === false || typeof settings?.ptcToolSend !== 'boolean') return settings?.toolSend === true;
  return settings.ptcToolSend && (installed === true || settings.toolSend === true);
}
