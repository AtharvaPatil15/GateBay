import { redirect } from 'next/navigation';
import { currentAuth } from '../server/session';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const auth = await currentAuth();
  if (!auth) redirect('/login');
  redirect(
    auth.role === 'building_manager'
      ? '/overview'
      : auth.role === 'company_admin'
        ? '/vehicles'
        : auth.role === 'guard'
          ? '/gate'
          : '/account',
  );
}
