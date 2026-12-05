import { useEffect, useCallback } from 'react';
import { postJson } from '@/lib/httpClient';

interface UseDeferredSubscriptionCheckProps {
  teamId?: number;
  enabled?: boolean;
  delay?: number;
}

export const useDeferredSubscriptionCheck = ({ 
  teamId, 
  enabled = true, 
  delay = 2000
}: UseDeferredSubscriptionCheckProps) => {
  
  const checkSubscription = useCallback(async (teamId: number) => {
    try {
      console.log('🔄 Starting deferred subscription check for team:', teamId);
      
      const response = await postJson('/api/subscription/check', { teamId });
      
      if (response.success) {
        console.log('✅ Subscription check completed:', response.subscriptionStatus);
      } else {
        console.error('❌ Subscription check failed:', response.error);
      }
    } catch (error) {
      console.error('❌ Subscription check request failed:', error);
    }
  }, []);

  useEffect(() => {
    if (!enabled || !teamId) return;

    const timeoutId = setTimeout(() => {
      checkSubscription(teamId);
    }, delay);

    return () => clearTimeout(timeoutId);
  }, [teamId, enabled, delay, checkSubscription]);

  return { checkSubscription };
}; 