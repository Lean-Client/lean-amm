// Use identical atomic-unit comparisons on the swap card and in quote_route.
// A full tie keeps the local route first and preserves existing venue order.
const order = {lean:0,jupiter:1,titan:2};
export function rankRoute(a,b) {
  for (const field of ["amount_out","minimum_out"]) {
    const x=BigInt(a[field]), y=BigInt(b[field]);
    if (x!==y) return x>y ? -1 : 1;
  }
  return order[a.venue]-order[b.venue];
}
