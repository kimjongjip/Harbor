export interface TerminalNotice {
  id: string;
  /** Empty for a notice of a team. */
  terminalId: string;
  /** The team it belongs to; a click opens that team. */
  teamId?: string;
  title: string;
  body: string;
  at: number;
  read: boolean;
}
