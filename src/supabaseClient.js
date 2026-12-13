import { createClient } from '@supabase/supabase-js';

// Keep the native APK and the web build pinned to this Supabase project's
// current public client configuration. Publishable keys are designed for
// browser/mobile use; never put a service_role or secret key in this file.
const supabaseUrl = 'https://modwafsmkiyptowrftgt.supabase.co';
const supabasePublishableKey = 'sb_publishable_KyTDFpB7xmmxA3yGadO70g_kWpP-978';

export const supabase = createClient(supabaseUrl, supabasePublishableKey);
