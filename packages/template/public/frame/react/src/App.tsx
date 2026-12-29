import Counter from './components/MicroCounter';
import reactLogo from './assets/react.svg';
import './App.css';

function App() {
  return (
    <div className="App">
      <div>
        <a href="https://vite.dev" target="_blank" rel="noreferrer">
          <img src="/vite.svg" className="logo" alt="Vite logo" />
        </a>
        <a href="https://react.dev" target="_blank" rel="noreferrer">
          <img src={reactLogo} className="logo react" alt="React logo" />
        </a>
      </div>
      <h1>Vite + React</h1>
      <div className="card">
        <Counter />
        <p>
          Edit <code>src/components/MicroCounter.tsx</code> and save to test HMR
        </p>
      </div>
      <p className="read-the-docs">Powered by @micro-reactive/react</p>
    </div>
  );
}

export default App;
