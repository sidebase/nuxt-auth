<script setup lang="ts">
import { definePageMeta, useAuth } from '#imports'

// Used for E2E testing of signing in during SSR, e.g. `/server-sign-in?username=smith`
definePageMeta({
  auth: false,
  middleware: async (to) => {
    if (import.meta.server) {
      await useAuth().signIn(
        { username: String(to.query.username), password: 'hunter2' },
        { redirect: false, callGetSession: false }
      )
    }
  }
})
</script>

<template>
  <div>Signed in on the server</div>
</template>
