import Link from 'next/link';
import { Gate } from './_ui/Gate';

export const metadata = { title: 'Page not found' };

export default function NotFound() {
  return (
    <Gate title="Page not found" lead="This address does not exist, or you cannot open it.">
      <Link className="btn primary wide" href="/">
        Go to the start page
      </Link>
    </Gate>
  );
}
