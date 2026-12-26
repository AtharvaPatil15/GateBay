import { errorText, okText, type Notice } from '../../server/messages';

/** Shows the result of the person's own last form. Nothing in the address can make a message appear. */
export function Flash({ notice }: { notice: Notice | null }) {
  const err = errorText(notice?.e);
  if (err)
    return (
      <p className="msg err" role="alert">
        {err}
      </p>
    );
  const done = okText(notice?.ok);
  if (done)
    return (
      <p className="msg ok" role="status">
        {done}
      </p>
    );
  return null;
}
