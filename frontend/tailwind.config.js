/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        swiggy: { orange: '#FC8019', ink: '#202124', slate: '#697386', surface: '#F7F7FA', green: '#1BA672' },
      },
      boxShadow: { card: '0 5px 24px rgba(32,33,36,.07)', lift: '0 12px 32px rgba(32,33,36,.12)' },
      fontFamily: { sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'] },
    },
  },
  plugins: [],
};
