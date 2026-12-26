/* DE Forge configuration.
   The only two values you must fill in are supabaseUrl and supabaseKey
   (Supabase dashboard -> Connect, or Settings -> API Keys). Both are safe to publish. */
window.DEFORGE_CONFIG = {
  supabaseUrl: "https://qrhhwusonxcgwxybukgf.supabase.co",            // e.g. "https://abcdxyzcompany.supabase.co"
  supabaseKey: "sb_publishable_JDYxj52UUsyzOIBARitiEw_qSaeYHRg",            // the publishable key ("sb_publishable_...") or the legacy anon key
  githubOAuth: false,         // set to true after you enable the GitHub provider in Supabase (see SETUP.md, step 5)
  repoName: "de-forge",       // name of the solutions repository created in each learner's GitHub account
  bridgeUrl: "http://127.0.0.1:8765",
  pyodideUrl: "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/"
};
