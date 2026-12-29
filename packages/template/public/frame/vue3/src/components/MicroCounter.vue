<script setup lang="ts">
import type { State } from 'micro-reactive';
import { useMicroRef } from '@micro-reactive/vue';

const props = defineProps<{
  count: State<number>;
}>();

const countRef = useMicroRef(() => props.count);
</script>

<template>
  <button type="button" @click="countRef++">count is {{ countRef }}</button>
</template>
