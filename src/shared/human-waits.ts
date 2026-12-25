// STUB until CONNECT 1135: the frozen HumanWait shape only — 1135's file replaces this one.

export interface HumanWait {
  id: string;
  workspaceId: string;
  kind: 'words' | 'formal-question' | 'permission' | 'gate' | 'stopped';
  line: string;
  sure: boolean;
  openedAt: number;
  slackThread?: unknown;
}
