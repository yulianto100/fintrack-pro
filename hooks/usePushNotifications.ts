'use client'

// Browser subscriptions are not delivery: keep push unavailable until a sender is deployed.
export function usePushNotifications() {
  return {
    supported: false, subscribed: false, loading: false,
    subscribe: async () => {}, unsubscribe: async () => {},
  }
}
