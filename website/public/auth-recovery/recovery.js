const params = new URLSearchParams(
  window.location.hash.slice(1)
);

const token = params.get('token_hash');
const button = document.getElementById('open-app');
const message = document.getElementById('message');
const help = document.getElementById('help');

if (token && /^[A-Za-z0-9_-]{20,256}$/.test(token)) {
  button.href =
    'novori://auth-confirm?token_hash=' +
    encodeURIComponent(token) +
    '&type=recovery';

  message.textContent =
    'Open Novori to securely choose a new password.';

  button.hidden = false;
  help.hidden = false;
} else {
  message.textContent =
    'This recovery link is missing or invalid. Please request a new password reset email from Novori.';
}
