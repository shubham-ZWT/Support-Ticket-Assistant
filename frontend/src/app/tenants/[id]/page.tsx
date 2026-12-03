import { redirect } from 'next/navigation';

export default async function TenantIndex({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/tenants/${id}/knowledge`);
}
