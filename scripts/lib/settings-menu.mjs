// The header's ⚙ menu (src/renderer/components/SettingsMenu.tsx): every rig that opens a setting goes through here.
export const SETTINGS_GEAR = '[data-settings-open]';
export const settingItem = (id) => `[data-setting="${id}"]`;

/** Opens the menu and waits for `id`'s line; the rig then clicks the returned selector itself. */
export async function openSettingsMenu(cdp, id, ms = 10000) {
  const sel = settingItem(id);
  const has = (s) => cdp.eval(`!!document.querySelector(${JSON.stringify(s)})`);
  const until = Date.now() + ms;
  while (!(await has(sel))) {
    if (Date.now() > until) throw new Error(`the settings menu shows no line ${sel}`);
    await cdp.eval(`(() => { const b = document.querySelector('${SETTINGS_GEAR}'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); })()`);
    await new Promise((r) => setTimeout(r, 150));
  }
  return sel;
}
