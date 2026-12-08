/**
 * Something the user may do, but should be asked about first: stock that would
 * go below zero, a count far off the book. A form shows the message with a
 * button to go ahead; the action runs again with force=1.
 */
export class NeedsConfirmation extends Error {
  constructor(
    message: string,
    public proceed: string,
  ) {
    super(message);
  }
}
