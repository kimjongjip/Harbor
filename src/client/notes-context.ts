import { createContext } from "react";
import type { NotesState } from "../shared/notes";

/** The small notes state every terminal header needs, and the way to open a
 * notebook. A detached window has no notes page, so it has no `open`. */
export const NotesContext = createContext<{
  state?: NotesState;
  open?(id: string): void;
}>({});
