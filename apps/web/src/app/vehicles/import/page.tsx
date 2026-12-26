import { services } from '../../../server/container';
import { requireAuth } from '../../../server/session';
import { Shell } from '../../_ui/Shell';
import { ImportForm } from './ImportForm';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Import vehicles' };

export default async function ImportPage() {
  const auth = await requireAuth(['building_manager', 'company_admin']);
  const companies =
    auth.role === 'building_manager'
      ? (await services().fleet.listCompanies(auth)).map((c) => ({ id: c.id, name: c.name }))
      : null;
  return (
    <Shell auth={auth} current="vehicles" title="Import vehicles" sub="Check first, then confirm">
      <ImportForm csrf={auth.csrf} companies={companies} />
    </Shell>
  );
}
