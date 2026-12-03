import dotenv from 'dotenv';

// Loads .env into process.env. Import it for its side effect, first, before anything that reads the environment.
// quiet: dotenv 17+ otherwise prints a line on every load, and the Action logs are public.
dotenv.config({ quiet: true });
