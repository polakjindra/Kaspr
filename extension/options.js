const DEFAULTS = { point: 'v', draw: 'p', record: 'r' };
const inputs = [...document.querySelectorAll('input[data-key]')];
const status = document.getElementById('status');
let keys = { ...DEFAULTS };

const show = () => inputs.forEach((input) => (input.value = keys[input.dataset.key]));

async function save(message) {
  await chrome.storage.local.set({ keys });
  show();
  status.textContent = message;
}

chrome.storage.local.get('keys').then((stored) => {
  keys = { ...DEFAULTS, ...stored.keys };
  show();
});

for (const input of inputs) {
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Tab' || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    const key = event.key.toLowerCase();
    if (!/^[a-z0-9]$/.test(key)) {
      status.textContent = 'Use a letter or a number.';
      return;
    }
    const action = input.dataset.key;
    // A key already in use swaps places, so two actions never share one.
    const other = Object.keys(keys).find((name) => name !== action && keys[name] === key);
    if (other) keys[other] = keys[action];
    keys[action] = key;
    save('Saved.');
  });
}

document.getElementById('reset').addEventListener('click', () => {
  keys = { ...DEFAULTS };
  save('Reset.');
});

// ---- marker colour
const swatches = [...document.querySelectorAll('[data-color]')];
const wheel = document.querySelector('.wheel input');

function showColor(color) {
  for (const swatch of swatches) swatch.setAttribute('aria-pressed', String(swatch.dataset.color === color));
  // A colour of your own is marked on the wheel.
  wheel.parentElement.classList.toggle('on', !swatches.some((s) => s.dataset.color === color));
  wheel.value = color;
}
const pickColor = (color) => {
  showColor(color);
  chrome.storage.local.set({ marker: color });
};
chrome.storage.local.get('marker').then((stored) => showColor(stored.marker ?? '#ff3b30'));
for (const swatch of swatches) swatch.addEventListener('click', () => pickColor(swatch.dataset.color));
wheel.addEventListener('input', () => pickColor(wheel.value));
