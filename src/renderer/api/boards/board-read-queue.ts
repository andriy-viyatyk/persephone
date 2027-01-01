import { PacedQueue } from "../../core/utils/scheduling";

/** Reads the names and icons of boards for lists. A list shows all boards at once, and there can be many. */
export const boardReadQueue = new PacedQueue();
