const EMAIL_STORAGE_KEY = 'spinfoam-email-capture';

const form = document.getElementById('email-form');
const emailInput = document.getElementById('email-address');
const successMessage = document.getElementById('success-message');

function getStoredEmails() {
  const stored = localStorage.getItem(EMAIL_STORAGE_KEY);
  if (!stored) return [];

  try {
    const parsed = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    console.warn('Unable to parse stored emails:', error);
    return [];
  }
}

function saveEmail(email) {
  const existing = getStoredEmails();
  const normalized = email.trim().toLowerCase();

  if (!normalized || existing.includes(normalized)) {
    return;
  }

  localStorage.setItem(EMAIL_STORAGE_KEY, JSON.stringify([...existing, normalized]));
}

if (form) {
  form.addEventListener('submit', (event) => {
    event.preventDefault();

    if (!emailInput || !emailInput.checkValidity()) {
      emailInput.focus();
      emailInput.reportValidity();
      return;
    }

    const emailValue = emailInput.value;
    saveEmail(emailValue);

    form.reset();

    if (successMessage) {
      successMessage.hidden = false;
      successMessage.textContent = `Thanks — ${emailValue.trim()} has been captured successfully.`;
    }
  });
}
