<script setup lang="ts">
import Counter from './MicroCounter.vue';
import { useMicroRef } from '@micro-reactive/vue';
<%#hasStore%>
import store from '../store';

const { count, message, reset } = store;
<%/hasStore%>
<%^hasStore%>
import { computed, state } from 'micro-reactive';

const count = state(0);
const message = computed(() => `double is ${count() * 2}`);
const reset = () => count(0);
<%/hasStore%>

defineProps<{ msg: string }>();
const countModel = useMicroRef(count);
const messageVal = useMicroRef(message);
</script>

<template>
  <h1>{{ msg }}</h1>

  <div class="card">
    <div class="input-row">
      <label class="input-label">
        Two-way model:
        <input
          :value="countModel"
          type="number"
          class="count-input"
          @input="countModel = Number(($event.target as HTMLInputElement).value) || 0"
        />
      </label>
    </div>
    <div class="counter-actions">
      <Counter :count="count" />
      <button type="button" @click="reset">Reset</button>
    </div>
    <p class="derived-badge">{{ messageVal }}</p>
    <p>
      Edit
      <code>src/components/MicroCounter.vue</code> to test HMR
    </p>
  </div>
  <p class="read-the-docs">Powered by @micro-reactive/vue</p>
</template>

<style scoped>
.input-row {
  margin-bottom: 1rem;
}
.input-label {
  display: inline-flex;
  align-items: center;
  gap: 0.6rem;
  font-size: 0.95rem;
}
.count-input {
  width: 5.5rem;
  padding: 0.45em 0.7em;
  border-radius: 8px;
  border: 1px solid #8884;
  background-color: transparent;
  color: inherit;
  font: inherit;
  text-align: center;
  transition: border-color 0.25s;
}
.count-input:focus {
  outline: none;
  border-color: #646cff;
}
.counter-actions {
  display: flex;
  gap: 0.75rem;
  justify-content: center;
  align-items: center;
}
.derived-badge {
  margin: 1rem 0 0;
  font-weight: 500;
  color: #42b883;
}
.read-the-docs {
  color: #888;
}
</style>
