/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        swiggy: {
          orange: '#ff5200',
          amber: '#fc8019',
          ink: '#02060c',
          charcoal: '#3d4152',
          slate: '#686b78',
          surface: '#f0f0f5',
          green: '#1ba672',
        },
      },
      boxShadow: {
        card: '0 4px 16px rgba(2, 6, 12, 0.06)',
        lift: '0 12px 28px rgba(2, 6, 12, 0.12)',
        nav: '0 15px 40px -20px rgba(40, 44, 63, 0.15)',
      },
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        display: ['"Plus Jakarta Sans"', 'Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
