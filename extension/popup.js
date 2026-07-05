function render(connected) {
  document.getElementById('dot').className = 'dot' + (connected ? ' on' : '');
  document.getElementById('state').textContent = connected ? 'Connected' : 'Disconnected';
}
chrome.runtime.sendMessage('status', (r) => render(r && r.connected));
document.getElementById('reconnect').addEventListener('click', () => {
  chrome.runtime.sendMessage('reconnect', () => {
    setTimeout(() => chrome.runtime.sendMessage('status', (r) => render(r && r.connected)), 500);
  });
});
