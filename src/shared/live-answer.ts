/** A piece of a text the model is writing. The CLI's screen and its saved
 * record have that text only later. */
export interface LiveAnswerPiece {
  /** One text of one response: `turn:step:attempt:block`. */
  answer: string;
  /** Characters of the text before this piece; 0 starts it anew. */
  from: number;
  text: string;
  /** The model has finished it. */
  done?: boolean;
  /** The response broke off and is written again: this text does not count. */
  gone?: boolean;
}
export type LiveAnswerEvent = {
  type: "terminal-live";
  id: string;
  sessionId: string;
} & LiveAnswerPiece;
