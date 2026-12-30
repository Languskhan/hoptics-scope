// Checks a companion frame's length before meshcore.js reads it. The library trusts the frame: its reader runs off
// the end of a short one, or quietly hands back fewer bytes than asked for. Tested by tests/test_frames.mjs.
import Constants from '../node_modules/@liamcottle/meshcore.js/src/constants.js';

const R = Constants.ResponseCodes, P = Constants.PushCodes;
// The fewest bytes each frame can have, its code included: the fixed fields meshcore.js reads.
const LEAST = new Map([
  [R.ContactsStart, 5], [R.Contact, 148], [R.EndOfContacts, 5], [R.SelfInfo, 58], [R.Sent, 10], [R.ContactMsgRecv, 13], [R.ChannelMsgRecv, 8],
  [R.CurrTime, 5], [R.BatteryVoltage, 3], [R.DeviceInfo, 20], [R.PrivateKey, 65], [R.ContactMsgRecvV3, 16], [R.ChannelMsgRecvV3, 11],
  [R.ChannelInfo, 50], [R.SignStart, 6], [R.Signature, 65], [R.Stats, 2], [R.ChannelDataRecv, 9],
  [P.Advert, 33], [P.PathUpdated, 33], [P.SendConfirmed, 9], [P.RawData, 4], [P.LoginSuccess, 8], [P.StatusResponse, 8], [P.LogRxData, 3],
  [P.TraceData, 13], [P.NewAdvert, 148], [P.TelemetryResponse, 8], [P.BinaryResponse, 6], [P.ControlData, 4],
]);
const STATS = [11, 14, 26];   // core, radio, packets

// A trace lists one signal per repeater but its path in bytes, and flags say how many bytes each repeater's code has.
export const traceSignals = (pathLen, flags) => pathLen >> (flags & 3);

export function frameOk(f) {
  const n = f.length;
  if (!n || n < (LEAST.get(f[0]) || 1)) return false;
  switch (f[0]) {
    case P.TraceData: return n >= 13 + f[2] + traceSignals(f[2], f[3]);
    case R.ChannelDataRecv: return n >= 9 + f[8];
    case R.ChannelInfo: return n === 50;                      // any other key length is never answered by the library
    case R.Stats: return n >= (STATS[f[1]] || 2);
    default: return true;
  }
}

// What to tell the command waiting for a frame that was thrown away, so it isn't left waiting for good: [event, data] or null.
export function standIn(code) {
  switch (code) {
    case R.ContactMsgRecv: case R.ContactMsgRecvV3: case R.ChannelMsgRecv: case R.ChannelMsgRecvV3: case R.ChannelDataRecv:
      return [R.ChannelDataRecv, null];                       // chat skips channel data, so it goes on to the next message
    case R.EndOfContacts: return [R.EndOfContacts, {}];
    case R.Sent: case R.ChannelInfo: return [R.Err, { errCode: null }];
    default: return null;
  }
}
