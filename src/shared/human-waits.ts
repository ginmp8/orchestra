// PLACEHOLDER (ticket #1136): #1135 owns this file and its frozen `HumanWait` shape (interface v1) — take ITS version at the CONNECT merge.

export type HumanWaitKind = 'words' | 'formal-question' | 'permission' | 'gate' | 'stopped';

export interface HumanWait {
  id: string;
  workspaceId: string;
  kind: HumanWaitKind;
  /** What the human must do, in one line. */
  line: string;
  sure: boolean;
  /** Epoch ms. */
  openedAt: number;
  slackThread?: string;
}

/** How a wait ended. */
export type HumanWaitEnd = 'answered' | 'dismissed' | 'closed';
