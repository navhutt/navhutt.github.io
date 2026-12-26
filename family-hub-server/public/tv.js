'use strict';
/* Shows a pairing code, then waits for someone signed in on a phone to approve it. */
(function () {
  var code = document.getElementById('code');
  var status = document.getElementById('status');

  function post(path) {
    return fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }).then(function (response) {
      if (!response.ok) throw Error('Request failed');
      return response.json();
    });
  }

  function start() {
    post('/api/pair/start').then(
      function (answer) {
        code.textContent = answer.code.slice(0, 4) + ' ' + answer.code.slice(4);
        status.textContent = 'Waiting for your phone…';
        setTimeout(poll, 4000);
      },
      function () {
        status.textContent = 'No connection. Trying again…';
        setTimeout(start, 15000);
      }
    );
  }

  function poll() {
    post('/api/pair/poll').then(
      function (answer) {
        if (answer.status === 'approved') location.replace('/?view=tv&theme=auto');
        else if (answer.status === 'expired') start();
        else setTimeout(poll, 4000);
      },
      function () {
        setTimeout(poll, 10000);
      }
    );
  }

  start();
})();
