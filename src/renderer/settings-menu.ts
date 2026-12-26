// The settings menu's content (SettingsMenu.tsx draws it): what is listed, in which group, and how a value reads.
export const SETTINGS_GROUPS = [
  { name: 'General', items: [
    { id: 'appearance', label: 'Appearance' },
    { id: 'sound', label: 'Notification sound' },
    { id: 'voice', label: 'Voice dictionary' },
  ] },
  { name: 'Agents', items: [
    { id: 'models', label: 'Default models & effort' },
    { id: 'accounts', label: 'Claude accounts' },
    { id: 'waits', label: 'T’attend' },
    { id: 'bloc-html', label: 'Bloc HTML' },
  ] },
  { name: 'Connections', items: [
    { id: 'mobile', label: 'Accès mobile' },
    { id: 'slack', label: 'Bot Slack' },
    { id: 'linear', label: 'Linear' },
    { id: 'browser', label: 'Browser profiles' },
  ] },
  { name: 'Fleet', items: [
    { id: 'memory', label: 'Memory guard' },
    { id: 'vague', label: 'Vague endormie' },
    { id: 'bus', label: 'Fleet bus mechanisms' },
  ] },
] as const;

export type SettingId = (typeof SETTINGS_GROUPS)[number]['items'][number]['id'];

export const onOff = (on: boolean): string => (on ? 'On' : 'Off');
export const countLabel = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
export const linearKeyLabel = (source: 'stored' | 'env' | 'none'): string =>
  source === 'stored' ? 'Key saved' : source === 'env' ? 'From environment' : 'No key';
