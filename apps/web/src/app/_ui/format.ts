/** A plate as people read it: MH12AB1234 becomes MH 12 AB 1234. Falls back to the stored text. */
export function showPlate(p: string): string {
  const m = /^([A-Z]{2})(\d{1,2})([A-Z]{1,3})(\d{4})$/.exec(p);
  return m ? `${m[1]} ${m[2]} ${m[3]} ${m[4]}` : p;
}
export const TYPE_LABEL: Record<string, string> = {
  CAR: 'Car',
  TWO_WHEELER: 'Two wheeler',
  OTHER: 'Other',
};
export const dateText = (d: Date | string | null): string =>
  d ? new Date(d).toISOString().slice(0, 10) : '';
export const q1 = (v: string | string[] | undefined): string | undefined =>
  Array.isArray(v) ? v[0] : v;
