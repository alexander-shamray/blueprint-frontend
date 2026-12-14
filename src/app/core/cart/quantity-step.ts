/** The fewest decimal places that write `step` exactly. */
function placesOf(step: number): number {
  let places = 0;
  while (places < 10 && Number(step.toFixed(places)) !== step) places++;
  return places;
}

/**
 * `quantity` moved by `by` steps and put on the step's own grid, which by 0 does
 * alone. Binary addition leaves it: 0.1 + 0.2 is not 0.3, and the platform refuses a
 * quantity that is no exact multiple (`client-architecture.md` §23).
 */
export function stepQuantity(quantity: number, step: number, by: number): number {
  return Number(((Math.round(quantity / step) + by) * step).toFixed(placesOf(step)));
}
