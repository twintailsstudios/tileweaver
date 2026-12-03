/** @type {import('tailwindcss').Config} */
module.exports = {
    content: [
        './index.html',
        './404.html',
        './js/**/*.js'
    ],
    theme: {
        extend: {
            colors: {
                slate: {
                    650: '#475569',
                    750: '#293548',
                    850: '#172033'
                }
            },
            spacing: {
                '0.2': '0.05rem',
                '13': '3.25rem'
            },
            scale: {
                '98': '0.98'
            }
        }
    },
    plugins: []
};
