import { effect } from 'micro-reactive';
<%#isModuleStore%>
import { count, increase, message, reset } from './store';
<%/isModuleStore%>
<%^isModuleStore%>
import store from './store';

const { count, increase, message, reset } = store;
<%/isModuleStore%>

export function setupCounter(
  counterButton: HTMLButtonElement,
  resetButton: HTMLButtonElement,
  messageElement: HTMLElement,
) {
  counterButton.addEventListener('click', () => increase());
  resetButton.addEventListener('click', () => reset());

  effect(() => {
    counterButton.textContent = `count is ${count()}`;
  });
  effect(() => {
    messageElement.textContent = message();
  });
}
