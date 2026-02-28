"use strict";

async function submitForm(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const endpoint = form.dataset.endpoint;
  const output = form.parentElement.querySelector("pre");

  const payload = Object.fromEntries(new FormData(form).entries());

  // Convert "true"/"false" values from selects into booleans.
  for (const [key, value] of Object.entries(payload)) {
    if (value === "true") {
      payload[key] = true;
    }
    if (value === "false") {
      payload[key] = false;
    }
  }

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    const data = await response.json();
    output.textContent = JSON.stringify(data, null, 2);
  } catch (err) {
    output.textContent = JSON.stringify({ ok: false, error: err.message }, null, 2);
  }
}

for (const form of document.querySelectorAll("form.queue-form")) {
  form.addEventListener("submit", submitForm);
}
