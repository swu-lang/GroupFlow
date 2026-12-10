/* HTTP requests and response adapters; the app supplies its existing state. */
(function (global) {
  "use strict";

  var SESSION_EXPIRED_MESSAGE = 'Your session expired due to inactivity. Please sign in again.';

  function createClient(state, handlers) {
    handlers = handlers || {};
    return async function api(path, method, body, asText) {
      var sessionVersion=state.sessionVersion||0;
      method = method || 'GET';
      var controller = new AbortController();
      var timeout = setTimeout(function(){ controller.abort(); }, 15000);
      var headers={'X-Viewing-Member':state.me||''};
      var multipart=body instanceof FormData;
      if(!multipart)headers['Content-Type']='application/json';
      try {
        var response = await fetch('/api/projects' + path, {
          method: method, headers: headers, credentials:'same-origin',
          body: body === undefined ? undefined : multipart?body:JSON.stringify(body),
          signal: controller.signal, cache: 'no-store'
        });
        if (!response.ok) {
          if(response.status===401&&path.indexOf('/auth/login')<0&&sessionVersion===(state.sessionVersion||0))state.authMember=null;
          var payload = await response.json().catch(function(){ return {}; });
          var detail = payload.detail;
          var message = Array.isArray(detail) ? detail.map(function(d){
            return d.loc.filter(function(k){return k!=='body';}).join(' · ') + ': ' + d.msg;
          }).join('\n') : (typeof detail === 'string' ? detail : 'The server could not complete this request.');
          var error = new Error(message);
          error.status = response.status;
          error.projectDeleted = response.status === 404 && message === 'Project not found';
          if(error.projectDeleted && handlers.onProjectDeleted && sessionVersion===(state.sessionVersion||0))handlers.onProjectDeleted();
          error.sessionExpired = response.status === 401 && message === SESSION_EXPIRED_MESSAGE;
          if(error.sessionExpired && handlers.onExpired && sessionVersion===(state.sessionVersion||0))handlers.onExpired();
          error.uncertain = method !== 'GET' && response.status >= 500;
          throw error;
        }
        var deadline=response.headers.get('X-Session-Expires-At');
        if(deadline && handlers.onSession && sessionVersion===(state.sessionVersion||0))handlers.onSession(deadline,response.headers.get('X-Session-Server-Time'));
        return response.status === 204 ? null : asText?await response.text():await response.json();
      } catch (error) {
        if (!error.status) {
          error = new Error('Unable to reach the server. Check your connection and try loading the project again.');
          error.uncertain = method !== 'GET';
        }
        throw error;
      } finally { clearTimeout(timeout); }
    };
  }

  function ageDays(timestamp) { return Math.max(0, Math.floor((Date.now()-Date.parse(timestamp))/864e5)); }
  function mapTask(t) {
    return Object.assign({},t,{owner:t.owner_id,due:t.due||'',updated:ageDays(t.blocked_since||t.status_changed_at),
      blockers:t.blockers.map(function(b){return Object.assign({},b,{waitingOn:b.waiting_on_id||'',saved:true,unassigned:b.waiting_on_id===null});})});
  }

  global.GroupFlowAPI = {
    createClient: createClient,
    SESSION_EXPIRED_MESSAGE: SESSION_EXPIRED_MESSAGE,
    ageDays: ageDays,
    mapTask: mapTask
  };
})(window);
