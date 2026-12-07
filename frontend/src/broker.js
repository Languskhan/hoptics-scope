// "Make my own broker": a guided Mosquitto setup on the repeater's own Pi.
// Scope can't install system software (that needs the Pi owner's sudo), so it builds the commands
// for the user to paste over SSH, then connects to the broker and shows what to enter on the boards.
// Home network only, password required, only the observer topic trees allowed. MIT licence.
import { h, clear } from './core.js';

export const USER_RE = /^[A-Za-z0-9_-]{3,32}$/;
const PASS_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';

export function makePassword(n = 20) {
  const out = [], buf = new Uint8Array(1);
  while (out.length < n) {
    crypto.getRandomValues(buf);
    if (buf[0] < 232) out.push(PASS_CHARS[buf[0] % PASS_CHARS.length]); // 232 = 4 * 58: no bias
  }
  return out.join('');
}

// The commands. The user name is checked against USER_RE before it is ever put in one,
// and the heredoc delimiter is quoted, so nothing in them is expanded by the shell.
export const INSTALL_CMD = 'sudo apt-get update && sudo apt-get install -y mosquitto mosquitto-clients';

export function settingsCmd(user) {
  if (!USER_RE.test(user)) throw new Error('bad user name');
  return [
    "sudo tee /etc/mosquitto/conf.d/hoptics.conf >/dev/null <<'HOPTICS'",
    '# Hoptics Scope: your own MQTT broker. Home network only: never port-forward 1883.',
    'listener 1883',
    'allow_anonymous false',
    'password_file /etc/mosquitto/hoptics.passwd',
    'acl_file /etc/mosquitto/hoptics.acl',
    'max_connections 64',
    'max_packet_size 65536',
    'HOPTICS',
    "sudo tee /etc/mosquitto/hoptics.acl >/dev/null <<'HOPTICS'",
    `user ${user}`,
    'topic readwrite meshcore/#',
    'topic readwrite msh/#',
    'HOPTICS',
  ].join('\n');
}

export function passwordCmd(user) {
  if (!USER_RE.test(user)) throw new Error('bad user name');
  return [
    `sudo mosquitto_passwd -c /etc/mosquitto/hoptics.passwd ${user}`,
    'sudo chown mosquitto:mosquitto /etc/mosquitto/hoptics.passwd /etc/mosquitto/hoptics.acl',
    'sudo chmod 600 /etc/mosquitto/hoptics.passwd /etc/mosquitto/hoptics.acl',
    'sudo systemctl enable mosquitto && sudo systemctl restart mosquitto && systemctl is-active mosquitto',
  ].join('\n');
}

export const REMOVE_CMD = [
  'sudo systemctl disable --now mosquitto',
  'sudo rm -f /etc/mosquitto/conf.d/hoptics.conf /etc/mosquitto/hoptics.passwd /etc/mosquitto/hoptics.acl',
  'sudo apt-get remove -y mosquitto mosquitto-clients',
].join('\n');

const CHECK_CMD = 'systemctl is-active mosquitto; sudo tail -n 20 /var/log/mosquitto/mosquitto.log';

// Clipboard: the async API needs https or localhost; the repeater page is usually plain http on the LAN.
async function copyText(text) {
  try { if (window.isSecureContext && navigator.clipboard) { await navigator.clipboard.writeText(text); return true; } } catch { /* fall through */ }
  const ta = h('textarea', { readonly: '', class: 'offscreen' });
  ta.value = text;
  document.body.append(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}

function cmdBlock(text) {
  const pre = h('pre', { class: 'cmd mono', text });
  const btn = h('button', { class: 'btn ghost sm', type: 'button', text: 'Copy' });
  btn.onclick = async () => {
    const ok = await copyText(pre.textContent);
    btn.textContent = ok ? 'Copied' : 'Select and copy';
    setTimeout(() => { btn.textContent = 'Copy'; }, 2000);
  };
  return h('div', { class: 'cmdwrap' }, pre, btn);
}

const step = (n, title, ...kids) => h('section', { class: 'bstep' }, h('h4', null, h('span', { class: 'num mono', text: String(n) }), title), ...kids);

// Where boards reach this Pi: the address the user opened the dashboard with.
const boardHost = () => (location.hostname || 'your-repeater').replace(/^\[|\]$/g, '');

export function brokerDrawer({ drawer, saveConfig, onSaved }) {
  const user = h('input', { class: 'search', value: 'hoptics', maxlength: 32, autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Broker user name' });
  const pass = h('input', { class: 'search mono', type: 'password', value: makePassword(), maxlength: 64, autocomplete: 'new-password', 'aria-label': 'Broker password' });
  const show = h('button', { class: 'btn ghost sm', type: 'button', text: 'Show' });
  show.onclick = () => { const v = pass.type === 'password'; pass.type = v ? 'text' : 'password'; show.textContent = v ? 'Hide' : 'Show'; };
  const fresh = h('button', { class: 'btn ghost sm', type: 'button', text: 'New password', onclick: () => { pass.value = makePassword(); paint(); } });
  const copyPass = h('button', { class: 'btn ghost sm', type: 'button', text: 'Copy' });
  copyPass.onclick = async () => { copyPass.textContent = (await copyText(pass.value)) ? 'Copied' : 'Select and copy'; setTimeout(() => { copyPass.textContent = 'Copy'; }, 2000); };
  const userMsg = h('p', { class: 'fine', hidden: true });
  const settingsBox = h('div'), passBox = h('div'), boardsBox = h('div');
  const msg = h('p', { class: 'fine', 'aria-live': 'polite' });

  const passOk = () => pass.value.length >= 12 && !/\s/.test(pass.value);
  function paint() {
    const u = user.value.trim();
    if (!USER_RE.test(u)) {
      userMsg.textContent = 'Use 3 to 32 letters, numbers, - or _.';
      userMsg.className = 'fine t-warn'; userMsg.hidden = false;
      clear(settingsBox).append(h('p', { class: 'fine', text: 'Pick a user name first.' }));
      clear(passBox);
    } else {
      userMsg.textContent = ''; userMsg.className = 'fine'; userMsg.hidden = true;
      clear(settingsBox).append(cmdBlock(settingsCmd(u)));
      clear(passBox).append(cmdBlock(passwordCmd(u)),
        h('p', { class: 'fine', text: 'It asks for the password twice and shows nothing as you type. Paste or type the one from step 1. The last line should say "active".' }));
    }
    clear(boardsBox).append(h('dl', { class: 'kv' }, [
      ['Server', boardHost()], ['Port', '1883'], ['TLS / SSL', 'Off'], ['User', USER_RE.test(u) ? u : '—'], ['Password', 'the one from step 1'],
      ['Topic root, MeshCore', 'meshcore'], ['Topic root, Meshtastic', 'msh'],
    ].map(([k, v]) => [h('dt', { text: k }), h('dd', { class: 'mono', text: v })])));
  }
  user.oninput = paint;
  pass.oninput = () => { msg.textContent = passOk() ? '' : 'Use at least 12 characters, no spaces.'; };

  const connect = async () => {
    const u = user.value.trim();
    if (!USER_RE.test(u)) { msg.textContent = 'Pick a valid user name in step 1.'; return; }
    if (!passOk()) { msg.textContent = 'The password needs at least 12 characters, no spaces.'; return; }
    msg.textContent = 'Saving…';
    try {
      await saveConfig({ net_source: 'mqtt', mqtt_host: '127.0.0.1', mqtt_port: 1883, mqtt_transport: 'tcp', mqtt_user: u, mqtt_pass: pass.value, mqtt_topic: 'meshcore/+/+/packets' });
      msg.textContent = 'Saved. Scope connects to your broker within a few seconds; the Network page shows Live, or what went wrong.';
      onSaved?.();
    } catch (e) { msg.textContent = `Could not save: ${e.message}`; }
  };

  paint();
  drawer('Make my own broker', h('div', { class: 'broker' },
    h('p', { class: 'fine', text: 'Optional. Most people point Hoptics Network at their region\'s feed instead. Make your own when you want your Hoptics boards to report to this Pi. It runs Mosquitto, the standard MQTT server, on this Pi: home network only, password required, and it only carries mesh observer topics.' }),
    step(1, 'Choose a login',
      h('div', { class: 'form' }, h('label', null, 'User name', user), h('label', null, 'Password', pass)), userMsg,
      h('div', { class: 'row gap' }, show, copyPass, fresh),
      h('p', { class: 'fine', text: 'Keep the password somewhere safe: you type it on the Pi in step 4 and on each board. Scope only saves it when you press Connect Scope.' })),
    step(2, 'Install Mosquitto', h('p', { class: 'fine', text: 'Sign in to the Pi over SSH (for example ssh pi@your-repeater) and paste this. It needs the Pi\'s own password for sudo.' }), cmdBlock(INSTALL_CMD)),
    step(3, 'Add the Hoptics settings', h('p', { class: 'fine', text: 'Paste this whole block. It lets your user read and write only the meshcore/ and msh/ topics, and turns off guest access.' }), settingsBox),
    step(4, 'Set the password and start it', passBox),
    step(5, 'Connect Scope', h('p', { class: 'fine', text: 'Points Hoptics Network at the broker on this Pi (127.0.0.1, port 1883).' }),
      h('div', { class: 'row gap' }, h('button', { class: 'btn primary', type: 'button', onclick: connect, text: 'Connect Scope' })), msg),
    step(6, 'Point your boards at it', h('p', { class: 'fine', text: 'In each board\'s MQTT or observer settings. The boards must be on the same network as this Pi.' }), boardsBox),
    h('details', { class: 'fine' }, h('summary', { text: 'Not working?' }),
      h('p', { text: 'Run this on the Pi. "active" means it is running; the log says why a board or Scope was refused (wrong password, or a topic outside meshcore/ and msh/).' }), cmdBlock(CHECK_CMD)),
    h('details', { class: 'fine' }, h('summary', { text: 'Remove the broker' }),
      h('p', { text: 'Stops it, deletes the Hoptics settings and password file, and uninstalls Mosquitto. Then set Hoptics Network back to Off or your region\'s feed.' }), cmdBlock(REMOVE_CMD)),
    h('ul', { class: 'checks' }, [
      'Never port-forward 1883 on your router: this broker is for your home network. To reach it from outside, use a VPN.',
      'Plain MQTT on your own network, so a board\'s password crosses your Wi-Fi unencrypted, like most home gear. Use a strong Wi-Fi password.',
      'Scope still only reads from the broker; it never publishes.',
    ].map((t) => h('li', { text: t })))));
}
