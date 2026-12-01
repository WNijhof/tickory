// "Terug" uit een scherm dat je vanuit een ander scherm opent (Productiviteit, en Voltooid via de knop bovenaan een lijst): de route
// onthoudt in `from` waar je vandaan kwam, zodat de knop Terug en de terugknop van Android daar weer uitkomen. Alleen platte waarden
// (type, id, …), dus geen keten van eerdere schermen; wat uit de opslag komt (de bewaarde route), wordt zo vanzelf nagekeken.

const TYPE = /^[a-z]{1,20}$/i;
const KEY = /^[a-z_]{1,20}$/i;

const plain = (v) => (typeof v === 'string' && v.length <= 200) || (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean';

/** Een route als `from`: alleen de platte velden (tekst, getal, ja/nee), zonder een eigen `from`-route erin. Null als het geen route is. */
export function fromRoute(route) {
  if (!route || typeof route !== 'object' || typeof route.type !== 'string' || !TYPE.test(route.type)) return null;
  const out = {};
  for (const [key, value] of Object.entries(route)) if (KEY.test(key) && plain(value)) out[key] = value;
  return out;
}

/**
 * `route` met waar je vandaan kwam (`here`, het scherm van nu). Blijf je op hetzelfde soort scherm (in Voltooid een ander project
 * kiezen), dan blijft het `from` van `here` staan: Terug gaat dan nog steeds naar waar je oorspronkelijk vandaan kwam.
 */
export function withFrom(route, here) {
  if (here && here.type === route.type) {
    const kept = fromRoute(here.from);
    return kept ? { ...route, from: kept } : { ...route };
  }
  const from = fromRoute(here);
  return from ? { ...route, from } : { ...route };
}

/** Waar Terug heen gaat: het scherm uit `from`, of null als er geen (bruikbaar) `from` is. */
export function backOf(route) {
  const from = fromRoute(route?.from);
  return from && from.type !== route.type ? from : null;
}
