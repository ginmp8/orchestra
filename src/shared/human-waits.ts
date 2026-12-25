// PLACEHOLDER of #1135's module (frozen interface v1), replaced by it at CONNECT: only what #1138 reads.
export type HumanWaitKind = 'words' | 'formal-question' | 'permission' | 'gate' | 'stopped';

export interface HumanWait {
  id: string;
  workspaceId: string;
  kind: HumanWaitKind;
  line: string;
  sure: boolean;
  openedAt: number;
  slackThread?: { channel: string; ts: string };
}
