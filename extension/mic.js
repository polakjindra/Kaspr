document.getElementById('allow').addEventListener('click', async () => {
  const status = document.getElementById('status');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    status.textContent = 'Done. Close this tab and press Alt+Shift+F on your prototype.';
  } catch (error) {
    status.textContent = `Not allowed (${error.name}). Check the site permissions for this page and your Windows microphone settings.`;
  }
});
