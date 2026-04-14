import { createClient } from '@supabase/supabase-js';

// Supabase initialization with fallback to prevent crash if env vars are missing
let rawUrl = import.meta.env.VITE_SUPABASE_URL || '';
let supabaseUrl = 'https://placeholder.supabase.co';

// If the user provided just the project ref, format it
if (rawUrl && !rawUrl.startsWith('http')) {
  supabaseUrl = `https://${rawUrl}.supabase.co`;
} else if (rawUrl) {
  supabaseUrl = rawUrl;
}

const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || 'placeholder';

if (!import.meta.env.VITE_SUPABASE_URL || !import.meta.env.VITE_SUPABASE_ANON_KEY) {
  console.warn('Supabase credentials missing in environment variables.');
}

// Suppress Vite WebSocket errors in the browser
if (typeof window !== 'undefined') {
  const originalError = console.error;
  console.error = (...args) => {
    if (args[0] && typeof args[0] === 'string' && args[0].includes('[vite] failed to connect to websocket')) {
      return;
    }
    originalError.apply(console, args);
  };
  
  window.addEventListener('unhandledrejection', (event) => {
    if (event.reason && event.reason.message && event.reason.message.includes('WebSocket')) {
      event.preventDefault();
    }
  });
}

let supabaseClient;
try {
  supabaseClient = createClient(supabaseUrl, supabaseAnonKey);
} catch (e) {
  console.error('Failed to initialize Supabase client:', e);
  // Fallback to a dummy client or the placeholder one
  supabaseClient = createClient('https://placeholder.supabase.co', 'placeholder');
}

export const supabase = supabaseClient;
