<script setup lang="ts">
import { nextTick } from 'vue'
import { definePageMeta, useAuthState } from '#imports'

// Used for E2E testing of a token which gets replaced and then restored during SSR
definePageMeta({
  auth: false,
  middleware: async () => {
    if (import.meta.server) {
      const { rawToken } = useAuthState()
      const originalToken = rawToken.value
      rawToken.value = 'x'.repeat(5000)
      await nextTick()
      rawToken.value = originalToken
      await nextTick()
    }
  }
})
</script>

<template>
  <div>Token restored on the server</div>
</template>
