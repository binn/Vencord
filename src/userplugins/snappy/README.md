# Snappy

Performance fixes found by profiling the client.

- Pauses the looping Quest promo videos. They used about 19% of a CPU core; idle busy time dropped from 25.8% to 4.7% once paused.
- Hides the Quest promo in the user panel.

## How it works

A capture-phase `play` listener pauses videos inside the Quest promo elements as soon as they start, and `snappy.css` hides the promo panel. GIF autoplay and animated emoji are left alone on purpose.
