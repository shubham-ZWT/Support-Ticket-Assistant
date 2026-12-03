// Usage: /demo.html?key=pk_live_...   (add this page's origin to the key's allowed origins)
var main = document.querySelector('main');
for (var i = 0; i < 24; i++) {
  var p = document.createElement('p');
  p.textContent = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.';
  main.appendChild(p);
}
var key = new URLSearchParams(location.search).get('key');
document.getElementById('key').textContent = key || 'missing: add ?key=pk_live_…';
if (key) {
  // Injected after the page has rendered, exactly like a customer's own <script async> tag.
  var s = document.createElement('script');
  s.src = '/widget.js';
  s.async = true;
  s.setAttribute('data-key', key);
  document.body.appendChild(s);
}
