import './style.css';
import typescriptLogo from './typescript.svg';
import { setupCounter } from './counter';

document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <div>
    <a href="https://vite.dev" target="_blank" rel="noreferrer">
      <img src="/vite.svg" class="logo" alt="Vite logo" />
    </a>
    <a href="https://www.typescriptlang.org/" target="_blank" rel="noreferrer">
      <img src="${typescriptLogo}" class="logo vanilla" alt="TypeScript logo" />
    </a>
    <h1>Vite + TypeScript</h1>
    <div class="card">
      <div class="counter-actions">
        <button id="counter" type="button"></button>
        <button id="reset" type="button">Reset</button>
      </div>
      <p id="message" class="derived-badge"></p>
    </div>
    <p class="read-the-docs">
      Powered by <code>micro-reactive</code> fine-grained signals
    </p>
  </div>
`;

setupCounter(
  document.querySelector<HTMLButtonElement>('#counter')!,
  document.querySelector<HTMLButtonElement>('#reset')!,
  document.querySelector<HTMLParagraphElement>('#message')!,
);
