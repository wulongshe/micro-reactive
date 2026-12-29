import './style.css';
import solidLogo from './assets/solid.svg';
import Counter from './components/MicroCounter';

export default function App() {
  return (
    <div>
      <div>
        <a href="https://vite.dev" target="_blank" rel="noreferrer">
          <img src="/vite.svg" class="logo" alt="Vite logo" />
        </a>
        <a href="https://www.solidjs.com/" target="_blank" rel="noreferrer">
          <img src={solidLogo} class="logo solid" alt="Solid logo" />
        </a>
      </div>
      <h1>Vite + Solid</h1>
      <div class="card">
        <Counter />
        <p>
          Edit <code>src/components/MicroCounter.tsx</code> and save to test HMR
        </p>
      </div>
      <p class="read-the-docs">Powered by @micro-reactive/solid</p>
    </div>
  );
}
