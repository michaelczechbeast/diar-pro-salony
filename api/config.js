// Vrací veřejnou adresu a veřejný (anon/publishable) klíč Supabase z proměnných prostředí Vercelu.
// Tajný service_role klíč se sem NIKDY nedává.
module.exports = (req, res) => {
  const env = process.env;
  const url = env.NEXT_PUBLIC_SUPABASE_URL || env.SUPABASE_URL || '';
  const key = env.NEXT_PUBLIC_SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY ||
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_PUBLISHABLE_KEY || '';
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.status(200).json({ url, key });
};
