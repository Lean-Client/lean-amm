// The relay resolves tables and rebuilds the entire transaction independently.
import { checkedRoutePacket } from "./routeRelay.js";
import { TITAN, decodeTitan, titanInstructions } from "./titanPacket.js";

export function titanPacket(params,simulation,read) {
  return checkedRoutePacket(params,simulation,read,TITAN,decodeTitan,titanInstructions);
}
