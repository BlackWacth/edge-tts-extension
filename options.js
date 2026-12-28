const DEFAULT_RATE = 1;
const slider = document.getElementById("rate");
const rateVal = document.getElementById("rateVal");
const resetBtn = document.getElementById("reset");

function render(v) {
  rateVal.textContent = `${Number(v).toFixed(2)}x`;
}

chrome.storage.sync.get({ rate: DEFAULT_RATE }, ({ rate }) => {
  const v = Number(rate) > 0 ? Number(rate) : DEFAULT_RATE;
  slider.value = String(v);
  render(v);
});

slider.addEventListener("input", () => {
  const v = Number(slider.value);
  render(v);
  chrome.storage.sync.set({ rate: v });
});

resetBtn.addEventListener("click", () => {
  slider.value = String(DEFAULT_RATE);
  render(DEFAULT_RATE);
  chrome.storage.sync.set({ rate: DEFAULT_RATE });
});
