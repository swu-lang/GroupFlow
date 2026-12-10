
(function () {
  "use strict";

  /* ---------- constants ---------- */
  var PAL = ["#0b7476", "#5b3aa6", "#9a5a00", "#a82f5e", "#2f6b24", "#2352b0"];
  var AGREE = [
    "Every task has one named owner before work starts",
    "Reply to project messages within one day",
    "Post a blocker as soon as you have one",
    "Write decisions in the decision log",
    "Keep files in one shared folder, named with a date and a short description"
  ];
  var STATUS = { todo: "To do", doing: "In progress", blocked: "Blocked", done: "Done" };
  var ORDER = ["todo", "doing", "blocked", "done"];
  var VIEWS = ["home", "board", "decisions", "trash", "settings"];
  var VIEW_LABEL = { home: "Home", board: "Task Board", decisions: "Decisions", trash: "Deleted Tasks", settings: "Project Settings" };
  var QUICK_GUIDE = `**Here's how to get started with GroupFlow.**

**1. Set Up Your Team**
Go to **Project Settings** (⚙) to add your teammates. You can assign them tasks even if they haven't joined yet. To invite someone, just copy their invite link and send it to them.

**2. Assign Tasks**
Click **+ Add Task** to create a task and choose who's responsible for it. Each task has one owner, so everyone knows who's doing what.

**3. Track Blockers**
If you can't finish a task because you're waiting on someone, mark it as **Blocked**. You can add more than one person you're waiting on and explain what you need from each of them.

**4. Check Progress**
Visit **Home** to see what needs attention. You can also use **Viewing as** to see what a teammate sees, but you won't be able to make changes in their view.

**5. Save Decisions and Resources**
Use **Decisions** to keep track of what your team agreed on. You can also attach files or add links. For shared documents and other useful links, use **Where Things Live** on Home.

**Tip:** Accidentally deleted a task? You can restore it anytime under **Deleted Tasks**.`;
  var seenGuides = {};
  var helpHintUntil = 0, helpHintTimer = null;

  /* ---------- state ---------- */
  var S = {
    view: "welcome", invitation: null, inviteToken: null, project: null, me: null, authMember: null, sessionVersion: 0, filter: "all", dialog: null, busy: false, needsReload: false,
    start: null, dform: { what: "", why: "", by: "team", errors: {} }, dsearch: "",
    lform: { label: "", url: "", open: false, errors: {}, editId: null }, lastFocus: null, editDecisionId: null, decisionModal: null, linkModal: null, settings: null
  };
  var nextId = 100;
  var currentProjectId = null;
  var loadError = '';
  var projectUnavailable=false;
  var WRITE_ACTIONS = ['settingssave','settingsadd','settingsedit','settingsremove','settingsconfirmremove',
    'startover','newtask','quick','savetask','deletetask','restoretask','restoredeleted',
    'adddep','removedep','toggledep','newblocker','togglelink','editlink','editlinkmodal','savelinkmodal',
    'removelinkmodal','editdecision','adddecision','deletedecision','copyinvite','removeattachment','editdecisionmodal','choosefile'];
  function canEdit() { return !!(S.authMember&&S.authMember.id===S.me); }
  function applyReadOnly() {
    if(!S.project||canEdit())return;
    document.querySelectorAll('#app [data-act],#dlg [data-act]').forEach(function(el){
      if(WRITE_ACTIONS.indexOf(el.getAttribute('data-act'))>=0){el.hidden=true;el.disabled=true;}
    });
    var editor=document.getElementById('h-add');
    if(editor){
      editor.closest('.panel').parentElement.hidden=true;
      document.getElementById('h-all').closest('.panel').parentElement.style.gridColumn='1 / -1';
    }
    document.querySelectorAll('#dlg input,#dlg select,#dlg textarea,[data-bind^="dform."],[data-decision-member],#settings-name,#settings-deadline,#settings-new-member,#settings-reassign').forEach(function(el){el.disabled=true;});
  }
  function resetStart() {
    S.start = {
      name: "", deadline: "", creator_name: "", password: "",
      members: [], input: "", demo: false,
      agreement: AGREE.map(function (t) { return { text: t, on: true }; }), errors: {}
    };
  }

  /* ---------- helpers ---------- */
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function fmtDate(iso) { return new Date(iso + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }); }
  function daysLeft(iso) { return Math.ceil((new Date(iso + "T23:59:59") - new Date()) / 864e5); }
  function plural(n, w) { return n + " " + w + (n === 1 ? "" : "s"); }
  function member(id) { return S.project.members.filter(function (m) { return m.id === id; })[0]; }
  function task(id) { return S.project.tasks.filter(function (t) { return t.id === id; })[0]; }
  function blockersOf(t) {
    if (Array.isArray(t.blockers)) return t.blockers;
    return t.waitingOn ? [{ id: "legacy-" + t.id, waitingOn: t.waitingOn, need: t.need || "", resolved: false }] : [];
  }
  function pendingOf(t) { return blockersOf(t).filter(function (b) { return !b.resolved; }); }
  function blockedText(t) {
    var ds = blockersOf(t);
    return ds.length ? ds.map(function (d) {
      var m = member(d.waitingOn);
      return '<div class="dep-summary' + (d.resolved ? ' done' : '') + '"><strong>' + (d.resolved ? '✓ Resolved · ' : 'Waiting on ') + esc(m ? m.name : 'Unassigned') + '</strong>: ' + esc(d.need) + '</div>';
    }).join('') : '<div class="small muted">No dependencies recorded.</div>';
  }
  function chip(m) { return '<span class="chip" style="background:' + m.color + '" aria-hidden="true">' + esc(m.name.charAt(0).toUpperCase()) + "</span>"; }
  function who(m, big) { return '<span class="who' + (big ? " big" : "") + '">' + chip(m) + esc(m.name) + "</span>"; }
  function dayTxt(n) { return n === 0 ? "today" : plural(n, "day"); }
  function ago(n) { return n === 0 ? "today" : n === 1 ? "yesterday" : n + " days ago"; }
  function isStalled(t) { return t.status === "doing" && t.updated >= 4; }

  var toastTimer = null;
  function toast(msg, persistent) {
    var el = document.getElementById("toast");
    el.textContent = msg; el.hidden = false;
    clearTimeout(toastTimer);
    if (!persistent) toastTimer = setTimeout(function () { el.hidden = true; }, 3200);
  }

  /* API snapshots are the only source of saved business data. */
  var expiryTimer=null, activityTimer=null, sessionExpiresAt=0, lastActivitySent=0, activitySending=false;
  var expiredDueToInactivity=false;
  var sessionCheckTimer=null, sessionCheckPending=false, sessionCheckInFlight=false;
  function stopSessionTracking() {
    S.sessionVersion++;
    clearTimeout(expiryTimer);clearTimeout(activityTimer);
    expiryTimer=null;activityTimer=null;sessionExpiresAt=0;
  }
  function expireSession() {
    stopSessionTracking();expiredDueToInactivity=true;
    S.authMember=null;S.me=null;S.dialog=null;S.linkModal=null;S.decisionModal=null;
    S.editDecisionId=null;S.dform={what:'',why:'',by:'team',errors:{}};
    rememberMember();closeNotice(false);render();renderDialog();
  }
  function trackSession(deadline,serverTime) {
    var remaining=Date.parse(deadline)-Date.parse(serverTime);
    if(!Number.isFinite(remaining))return;
    expiredDueToInactivity=false;
    sessionExpiresAt=Date.now()+Math.max(0,remaining);
    clearTimeout(expiryTimer);
    expiryTimer=setTimeout(checkSessionExpiry,Math.max(0,Math.ceil(remaining)));
  }
  function checkSessionExpiry() {
    if(!S.authMember||!sessionExpiresAt)return;
    var remaining=sessionExpiresAt-Date.now();
    if(remaining<=0)expireSession();
    else {clearTimeout(expiryTimer);expiryTimer=setTimeout(checkSessionExpiry,Math.ceil(remaining));}
  }
  async function sendUserActivity() {
    activityTimer=null;
    if(!S.authMember||activitySending)return;
    if(Date.now()>=sessionExpiresAt){checkSessionExpiry();return;}
    activitySending=true;lastActivitySent=Date.now();
    var version=S.sessionVersion;
    try { await api(projectPath('/auth/activity'),'POST'); }
    catch(error) {
      if(error.status===401&&version===S.sessionVersion)expireSession();
      /* Network failures do not extend the last confirmed session deadline. */
    } finally { activitySending=false; }
  }
  function userActivity(event) {
    if(!event.isTrusted||!S.authMember||!sessionExpiresAt||sessionCheckPending||sessionCheckInFlight)return;
    if(Date.now()>=sessionExpiresAt){checkSessionExpiry();return;}
    if(activityTimer===null)activityTimer=setTimeout(sendUserActivity,Math.max(0,1000-(Date.now()-lastActivitySent)));
  }
  ['pointerdown','pointermove','keydown','wheel','touchstart'].forEach(function(type){
    document.addEventListener(type,userActivity,{capture:true,passive:true});
  });
  document.addEventListener('visibilitychange',function(){if(!document.hidden)queueSessionCheck();});
  window.addEventListener('focus',queueSessionCheck);
  var api = window.GroupFlowAPI.createClient(S,{onSession:trackSession,onExpired:expireSession,onProjectDeleted:showProjectUnavailable});
  var ageDays = window.GroupFlowAPI.ageDays;
  var mapTask = window.GroupFlowAPI.mapTask;
  function resetMemberDrafts() {
    S.dialog=null;S.linkModal=null;S.decisionModal=null;S.editDecisionId=null;
    S.dform={what:'',why:'',by:'team',errors:{}};S.filter='all';S.settings=null;
    closeNotice(false);
  }
  function showProjectUnavailable() {
    if(projectUnavailable)return;
    projectUnavailable=true;forgetRecentProject(currentProjectId);stopSessionTracking();
    sessionCheckPending=false;clearTimeout(sessionCheckTimer);
    S.project=null;S.authMember=null;S.me=null;S.invitation=null;S.inviteToken=null;loadError='';
    resetMemberDrafts();rememberMember();
    try {if(localStorage.getItem('groupflow.projectId')===currentProjectId)localStorage.removeItem('groupflow.projectId');}
    catch(error) { /* The unavailable project page also works without storage. */ }
    render();renderDialog();
  }
  async function readSession() {
    try {return await api(projectPath('/auth/session'));}
    catch(error) {if(error.status===401)return {member:null};throw error;}
  }
  function queueSessionCheck() {
    if(document.hidden||!currentProjectId||projectUnavailable||(!S.project&&!S.invitation))return;
    sessionCheckPending=true;
    clearTimeout(sessionCheckTimer);
    sessionCheckTimer=setTimeout(syncSession,100);
  }
  async function syncSession() {
    if(S.busy||sessionCheckInFlight)return;
    sessionCheckPending=false;sessionCheckInFlight=true;
    var previous=S.authMember, version=S.sessionVersion;
    try {
      var result=await readSession();
      if(projectUnavailable||version!==S.sessionVersion||S.invitation)return;
      var actual=result.member;
      if((previous&&previous.id)===(actual&&actual.id))return;
      S.sessionVersion++;clearTimeout(activityTimer);activityTimer=null;
      S.authMember=actual;S.me=actual?actual.id:null;
      resetMemberDrafts();rememberMember();
      if(actual){
        if(!S.project.members.some(function(m){return m.id===actual.id;}))S.project.members.push(actual);
        S.project.members=S.project.members.map(function(m){return m.id===actual.id?actual:m;});
        S.settings=settingsDraft();render();renderDialog();
        var p=await api(projectPath());applyProject(p);S.settings=settingsDraft();
        render();renderDialog();toast('Your signed-in account has changed to '+actual.name+'.');
      } else {
        stopSessionTracking();render();renderDialog();toast('Your session is no longer active. Please sign in again.');
        var signedOutProject=await api(projectPath());applyProject(signedOutProject);render();
      }
    } catch(error) {
      if(!error.projectDeleted&&!error.sessionExpired)toast('Unable to check your session. Please try again.');
    } finally {
      sessionCheckInFlight=false;
      if(sessionCheckPending)queueSessionCheck();
    }
  }
  function applyProject(p) {
    currentProjectId = p.id;
    S.project = Object.assign({},p,{tasks:p.tasks.map(mapTask),deletedTasks:p.deleted_tasks.map(mapTask),links:p.resources,
      decisions:p.decisions.map(function(d){return Object.assign({},d,{ago:ageDays(d.created_at)});})});
    delete S.project.authenticated_member;
    if(S.authMember)S.authMember=S.project.members.find(function(m){return m.id===S.authMember.id;})||null;
    if(!S.authMember)S.me=null;
    else if(!S.project.members.some(function(m){return m.id===S.me;}))S.me=S.authMember.id;
    rememberMember();
    rememberProject(p.id);
    rememberRecentProject(p);
    S.needsReload = false;
  }
  function recentProjects() {
    try {
      var records=JSON.parse(localStorage.getItem('groupflow.recentProjects')||'[]');
      if(!Array.isArray(records))return [];
      return records.filter(function(p){return p&&typeof p.id==='string'&&typeof p.name==='string';}).map(function(p){return {id:p.id,name:p.name};});
    } catch(error) { return []; }
  }
  function saveRecentProjects(records) {
    try { localStorage.setItem('groupflow.recentProjects',JSON.stringify(records)); }
    catch(error) { /* Recent projects are optional browser preferences. */ }
  }
  function rememberRecentProject(project) {
    saveRecentProjects([{id:project.id,name:project.name}].concat(recentProjects().filter(function(p){return p.id!==project.id;})));
  }
  function forgetRecentProject(id) {
    saveRecentProjects(recentProjects().filter(function(p){return p.id!==id;}));
  }
  function projectURL(id) {
    var url=new URL(location.pathname,location.origin);
    url.searchParams.set('project',id);
    url.hash='home';
    return url.href;
  }
  async function shareProject() {
    var url=projectURL(currentProjectId);
    try {
      await navigator.clipboard.writeText(url);
      toast('Project link copied');
    } catch(error) {
      showNotice('Share Project','Copy this project link. Members will still need to sign in.');
      var input=document.createElement('input');input.className='f';input.type='text';input.readOnly=true;input.value=url;input.setAttribute('aria-label','Project link');
      noticeRoot.querySelector('#notice-content').appendChild(input);input.focus();input.select();
    }
  }
  function rememberProject(id) {
    try {
      if (id) localStorage.setItem('groupflow.projectId',id);
      else localStorage.removeItem('groupflow.projectId');
    } catch (error) { /* The URL also preserves the project ID when storage is unavailable. */ }
    var url = new URL(location.href);
    if (id) url.searchParams.set('project',id);
    else { url.searchParams.delete('project'); url.hash=''; }
    history.replaceState(null,'',url.pathname+url.search+url.hash);
  }
  function projectPath(suffix) { return '/' + currentProjectId + (suffix||''); }
  function rememberMember() {
    try {
      if(S.me)localStorage.setItem('groupflow.memberId',S.me);
      else localStorage.removeItem('groupflow.memberId');
    } catch(error) { /* Member selection is an optional preference. */ }
  }
  async function perform(label, work, success) {
    if (S.busy) return;
    S.busy = true;
    var active = document.activeElement;
    var controls = Array.from(document.querySelectorAll('button,input,select,textarea')).filter(function(el){return !el.disabled;});
    controls.forEach(function(el){el.disabled=true;});
    app.setAttribute('aria-busy','true');
    toast(label,true);
    var error = null, result;
    try { result = await work(); } catch (caught) { error=caught; }
    S.busy=false;
    if(sessionCheckPending)queueSessionCheck();
    controls.forEach(function(el){if(el.isConnected)el.disabled=false;});
    applyReadOnly();
    app.removeAttribute('aria-busy');
    document.getElementById('toast').hidden=true;
    if (error) {
      if(error.projectDeleted){showProjectUnavailable();return;}
      if(error.sessionExpired){expireSession();return;}
      if((error.status===401||error.refreshDecision)&&S.project){render();renderDialog();}
      if (error.uncertain) S.needsReload=true;
      showNotice('Request could not be completed',error.message + (S.needsReload ? '\nYour last change may already be saved. Reload the project before making another change.' : ''),
        S.needsReload ? function(){loadProject();} : null,S.needsReload ? 'Reload project' : 'OK');
    } else {
      success(result);
      if (active && active.isConnected && !active.disabled) active.focus();
    }
  }
  function changeProject(method,suffix,body,success,message) {
    if(!canEdit()){showNotice('Read-only view','Sign in and select your own member view to make changes.');return;}
    if (S.needsReload) { loadProject(); return; }
    perform('Saving…',async function(){
      var result=await api(projectPath(suffix),method,body);
      try { return {project:await api(projectPath()),result:result}; }
      catch (error) { S.needsReload=true; error.message='The change was saved, but the project could not be reloaded. Check your connection and reload the project.'; throw error; }
    },function(data){applyProject(data.project);if(success)success(data.result);render();renderDialog();toast(message||'Saved');});
  }
  function clearProject() {
    projectUnavailable=false;sessionCheckPending=false;clearTimeout(sessionCheckTimer);
    stopSessionTracking();expiredDueToInactivity=false;
    S.project=null;S.me=null;S.authMember=null;S.dialog=null;S.linkModal=null;S.decisionModal=null;S.settings=null;S.needsReload=false;
    S.editDecisionId=null;S.dform={what:'',why:'',by:'team',errors:{}};S.dsearch='';S.filter='all';
    currentProjectId=null;loadError='';rememberProject(null);rememberMember();resetStart();go('welcome');renderDialog();
  }
  function loadProject() {
    if (!currentProjectId) { render();return; }
    loadError='';
    perform('Loading project…',async function(){
      try {
        var project=await api(projectPath());
        var session=await readSession();
        S.authMember=expiredDueToInactivity?null:session.member;
        S.me=S.authMember?S.authMember.id:null;
        return project;
      }
      catch(error) {
        if(error.status===404) return null;
        loadError=error.message;
        render();
        throw error;
      }
    },function(p){
      if(!p){showProjectUnavailable();return;}
      applyProject(p);S.dialog=null;S.linkModal=null;S.decisionModal=null;S.settings=settingsDraft();
      S.editDecisionId=null;S.dform={what:'',why:'',by:'team',errors:{}};
      var view=location.hash.slice(1);go(VIEWS.indexOf(view)>-1?view:'home');renderDialog();
    });
  }

  function signIn() {
    if(S.authMember)return;
    var name=document.getElementById('login-name').value;
    var password=document.getElementById('member-password').value;
    if(!name||!password){toast('Select your name and enter your password.');return;}
    perform('Signing in…',function(){return api(projectPath('/auth/login'),'POST',{name:name,password:password});},function(data){
      S.authMember=data.member;S.me=data.member.id;S.dialog=null;S.linkModal=null;S.decisionModal=null;S.settings=settingsDraft();
      rememberMember();go('home');renderDialog();toast('Signed in as '+data.member.name);
    });
  }
  function loginHTML() {
    var options=S.project.members.filter(function(m){return m.status==='active';}).map(function(m){
      return '<option value="'+esc(m.name)+'">'+esc(m.name)+'</option>';
    }).join('');
    return '<div class="start"><section class="panel"><h1>Member sign in</h1><p class="muted">'+esc(S.project.name)+'</p>'+
      (expiredDueToInactivity?'<p class="err" role="alert">'+esc(window.GroupFlowAPI.SESSION_EXPIRED_MESSAGE)+'</p>':'')+
      '<form id="member-login-form"><label class="field">Your name<select class="f" id="login-name" autocomplete="username" required><option value="" selected disabled>Choose your account</option>'+options+'</select></label>'+
      '<label class="field">Password<input type="password" id="member-password" autocomplete="current-password" required></label><button type="submit" class="btn primary">Sign in</button></form>'+
      '<p class="muted small">Pending members must activate their invitation before signing in.</p>'+backToProjectsButton()+'</section></div>';
  }
  function copyInvite(id) {
    var target=member(id);
    perform('Creating invitation…',async function(){
      var result=await api(projectPath('/members/'+id+'/invite'),'POST');
      var url=new URL(location.pathname,location.origin);url.searchParams.set('project',currentProjectId);url.hash='invite='+result.token;
      var copied=false;
      try { await navigator.clipboard.writeText(url.href);copied=true; } catch(error) { /* Allow manual copying when clipboard access is unavailable. */ }
      return {url:url.href,copied:copied};
    },function(result){
      if(result.copied){toast('Invite link copied for '+target.name);return;}
      showNotice('Invite '+target.name,'Copy this member-specific link. It replaces any previous invitation for this member.');
      var input=document.createElement('input');input.type='text';input.id='invite-link';input.readOnly=true;input.value=result.url;input.setAttribute('aria-label','Member invite link');
      noticeRoot.querySelector('#notice-content').appendChild(input);input.select();
    });
  }
  function loadInvitation() {
    S.invitation={loading:true};render();
    perform('Loading invitation…',async function(){
      try {
        var invitation=await api(projectPath('/auth/invitation'),'POST',{token:S.inviteToken});
        return {invitation:invitation,session:await readSession()};
      }
      catch(error){S.invitation={error:error.message};render();throw error;}
    },function(data){S.invitation=data.invitation;render();confirmInvitationAccount(data.session.member);});
  }
  function confirmInvitationAccount(current,onContinue) {
    if(current&&current.id!==S.invitation.member.id&&S.invitation.confirmedMemberId!==current.id){
      showNotice('Switch signed-in account?', 'You are currently signed in as '+current.name+'. Continuing activation as '+S.invitation.member.name+' will change the signed-in account for this project in all tabs in this browser.',function(){
        S.invitation.confirmedMemberId=current.id;
        if(onContinue)onContinue();
      },'Continue');
    } else if(onContinue)onContinue();
  }
  function invitationHTML() {
    var invitation=S.invitation;
    if(invitation.loading)return '<div class="start"><section class="panel"><h1>Loading invitation…</h1></section></div>';
    if(invitation.error)return '<div class="start"><section class="panel"><h1>Invitation unavailable</h1><p class="err" role="alert">'+esc(invitation.error)+'</p><button class="btn" data-act="openproject">Open project</button><button class="btn" data-act="retryinvite">Retry</button></section></div>';
    return '<div class="start"><section class="panel"><h1>Join '+esc(invitation.project_name)+'</h1><p>You have been invited as <strong id="invited-name">'+esc(invitation.member.name)+'</strong>.</p><p class="muted small">Set your password to activate your existing team membership. Your assigned tasks will stay with you.</p>'+
      '<label class="field">Password<span class="hint">At least 8 characters.</span><input type="password" id="invite-password" autocomplete="new-password" minlength="8" maxlength="128"></label>'+
      '<button class="btn primary" data-act="activate">Activate and sign in</button><button class="btn" data-act="openproject">Open project</button></section></div>';
  }
  function activateInvitation() {
    var password=document.getElementById('invite-password').value;
    if(password.length<8||!password.trim()){toast('Choose a password with at least 8 characters.');return;}
    perform('Checking session…',readSession,function(session){confirmInvitationAccount(session.member,function(){finishInvitationActivation(password);});});
  }
  function finishInvitationActivation(password) {
    perform('Activating membership…',async function(){
      var result=await api(projectPath('/auth/activate'),'POST',{token:S.inviteToken,password:password});
      S.authMember=result.member;S.me=result.member.id;S.invitation=null;S.inviteToken=null;location.hash='home';rememberMember();rememberProject(currentProjectId);
      try{return await api(projectPath());}
      catch(error){S.needsReload=true;error.message='Your membership was activated. Reload the project to continue.';throw error;}
    },function(p){applyProject(p);S.settings=settingsDraft();go('home');toast('Welcome, '+S.authMember.name);showFirstGuide();});
  }
  function signOut() {
    perform('Signing out…',function(){return api(projectPath('/auth/logout'),'POST');},function(){
      stopSessionTracking();expiredDueToInactivity=false;
      S.authMember=null;S.me=null;S.dialog=null;S.linkModal=null;S.decisionModal=null;rememberMember();render();renderDialog();toast('Signed out');
    });
  }

  /* Accessible, consistent custom alert/confirm dialogs. */
  var noticeAction = null;
  var noticeReturnFocus = null;
  var noticeRoot = document.getElementById('notice');
  function closeNotice(accepted) {
    if (noticeRoot.hidden) return;
    noticeRoot.hidden = true;
    noticeRoot.innerHTML = '';
    var cb = noticeAction;
    noticeAction = null;
    var focusTarget = noticeReturnFocus;
    noticeReturnFocus = null;
    if (accepted && cb) cb();
    if (focusTarget && focusTarget.isConnected && typeof focusTarget.focus === 'function') focusTarget.focus();
  }
  function showNotice(title, message, onConfirm, confirmLabel) {
    noticeReturnFocus = document.activeElement;
    noticeAction = onConfirm || null;
    noticeRoot.innerHTML = '<div class="notice-card" role="dialog" aria-modal="true" aria-labelledby="notice-title" aria-describedby="notice-content">' +
      '<h2 id="notice-title"></h2><div class="notice-content" id="notice-content"></div>' +
      '<div class="notice-actions">' + (onConfirm ? '<button class="btn" type="button" data-notice="cancel">Cancel</button>' : '') +
      '<button class="btn primary" type="button" data-notice="confirm"></button></div></div>';
    noticeRoot.querySelector('#notice-title').textContent = title;
    noticeRoot.querySelector('#notice-content').textContent = message;
    noticeRoot.querySelector('[data-notice="confirm"]').textContent = confirmLabel || (onConfirm ? 'Confirm' : 'OK');
    noticeRoot.hidden = false;
    noticeRoot.querySelector('[data-notice="confirm"]').focus();
  }
  function showQuickGuide(firstUse) {
    showNotice('Quick Guide',QUICK_GUIDE,null,firstUse?'Got it':'OK');
    noticeRoot.querySelector('.notice-card').classList.add('quick-guide');
    noticeRoot.querySelector('#notice-content').innerHTML='<div class="guide-save-link"><strong><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m10 13 4-4m-6 8-1 1a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0m0 10a4 4 0 0 0 6 0l5-5a4 4 0 0 0-6-6l-1 1"/></svg> Save Your Project Link</strong><p>GroupFlow doesn\'t use a central account system, so make sure to save your project link. You can copy it anytime using Share Project.</p></div>'+esc(QUICK_GUIDE).replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>');
    if(firstUse)noticeAction=function(){
      helpHintUntil=Date.now()+4000;
      var help=app.querySelector('[data-act="showhelp"]');
      if(help)help.classList.add('guide-hint');
      clearTimeout(helpHintTimer);
      helpHintTimer=setTimeout(function(){
        helpHintUntil=0;
        var currentHelp=app.querySelector('[data-act="showhelp"]');
        if(currentHelp)currentHelp.classList.remove('guide-hint');
      },4000);
      toast('You can find this guide anytime under Help.');
    };
  }
  function showFirstGuide() {
    if(!S.authMember||!S.project)return;
    var key='groupflow.guideSeen.'+S.project.id+'.'+S.authMember.id;
    if(seenGuides[key])return;
    try {
      if(localStorage.getItem(key)==='1')return;
      localStorage.setItem(key,'1');
    } catch(error) { /* Keep the guide usable when browser storage is unavailable. */ }
    seenGuides[key]=true;
    showQuickGuide(true);
  }
  noticeRoot.addEventListener('click', function(ev) {
    var button = ev.target.closest('[data-notice]');
    if (button) closeNotice(button.getAttribute('data-notice') === 'confirm');
  });
  noticeRoot.addEventListener('keydown', function(ev) {
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeNotice(false); return; }
    if (ev.key === 'Tab') {
      var buttons = Array.from(noticeRoot.querySelectorAll('button'));
      var first = buttons[0], last = buttons[buttons.length - 1];
      if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
    }
  });

  /* ---------- routing ---------- */
  function go(view) {
    S.view = view;
    if (view !== "start" && view !== "welcome" && location.hash !== "#" + view) { try { location.hash = view; } catch (e) { /* ignore */ } }
    render();
    var m = document.getElementById("main");
    if (m) { m.focus({ preventScroll: true }); }
    window.scrollTo(0, 0);
  }
  window.addEventListener("hashchange", function () {
    if(S.busy)return;
    if(currentProjectId&&location.hash.indexOf('#invite=')===0){S.inviteToken=location.hash.slice(8);loadInvitation();return;}
    var h = location.hash.replace("#", "");
    if (S.project && VIEWS.indexOf(h) > -1 && h !== S.view) { S.view = h; render(); }
  });

  /* ---------- render ---------- */
  var app = document.getElementById("app");
  function render() {
    if(projectUnavailable){app.innerHTML='<div class="start"><section class="panel"><h1>Project unavailable</h1><p class="muted">This project has been deleted and is no longer available.</p>'+backToProjectsButton()+'</section></div>';return;}
    if(S.invitation){app.innerHTML=invitationHTML();return;}
    if(loadError&&!S.project){
      app.innerHTML='<div class="start"><section class="panel"><h1>Unable to load project</h1><p class="err" role="alert">'+esc(loadError)+'</p><button class="btn primary" data-act="retryload">Retry</button>'+backToProjectsButton()+'</section></div>';return;
    }
    if(S.project&&!S.authMember){app.innerHTML=loginHTML();return;}
    if(S.project){
      S.project.tasks.concat(S.project.deletedTasks).forEach(function(t){t.updated=ageDays(t.blocked_since||t.status_changed_at);});
      S.project.decisions.forEach(function(d){d.ago=ageDays(d.created_at);});
    }
    if (S.view === "start") { app.innerHTML = startHTML(); return; }
    if (!S.project) { app.innerHTML = currentProjectId ? '<div class="start"><section class="panel"><p role="status">Loading project…</p></section></div>' : welcomeHTML(); return; }
    var inner = S.view === "home" ? homeHTML() : S.view === "board" ? boardHTML() : S.view === "trash" ? trashHTML() : S.view === "settings" ? settingsHTML() : decisionsHTML();
    app.innerHTML = headerHTML() + inner + footerHTML();
    if (S.view === "decisions") renderDList();
    applyReadOnly();
  }

  function headerHTML() {
    var p = S.project, dl = daysLeft(p.deadline);
    var dlText = dl < 0 ? "Deadline passed" : dl === 0 ? "Due today" : plural(dl, "day") + " left";
    var tabs = VIEWS.filter(function (v) { return v !== "settings"; }).map(function (v) {
      return '<button type="button" data-act="nav" data-view="' + v + '"' + (S.view === v ? ' aria-current="page"' : "") + ">" + VIEW_LABEL[v] + "</button>";
    }).join("");
    var owned = p.tasks.every(function (t) { return t.owner; });
    return '<header class="top"><div><div class="project-title-row"><h1>' + esc(p.name) + '</h1><button type="button" class="project-settings-button" data-act="opensettings" title="Project settings" aria-label="Open project settings"'+(S.view==='settings'?' aria-current="page"':'')+'>⚙</button>'+'<button type="button" class="btn small share-project" data-act="shareproject"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m10 13 4-4m-6 8-1 1a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0m0 10a4 4 0 0 0 6 0l5-5a4 4 0 0 0-6-6l-1 1"/></svg> Share Project</button></div><div class="meta"><span class="pill">' + dlText + " · due " + fmtDate(p.deadline) +
      '</span><span class="pill ok">' + (owned ? "Every task has an owner" : "Some tasks have no owner") + "</span></div></div>" +
      '</header>' + identityBarHTML() +
      '<nav class="tabs" aria-label="Project sections">' + tabs + '<button type="button" class="nav-help'+(Date.now()<helpHintUntil?' guide-hint':'')+'" data-act="showhelp" aria-label="Open Quick Guide">? Help</button></nav>' + '<main id="main" tabindex="-1">';
  }
  function identityBarHTML() {
    var members = S.project.members.filter(function(m){return m.id===S.authMember.id;}).concat(
      S.project.members.filter(function(m){return m.id!==S.authMember.id;}));
    var options = members.map(function(m) {
      var waiting = S.project.tasks.reduce(function(sum,t){
        if (t.status !== 'blocked') return sum;
        return sum + pendingOf(t).filter(function(d){return d.waitingOn===m.id;}).length;
      },0);
      return '<button type="button" class="identity-member" data-act="viewmember" data-id="'+esc(m.id)+'" aria-pressed="'+(S.me===m.id?'true':'false')+'">'+chip(m)+ '<span>'+esc(m.name)+'</span>'+
        (waiting ? '<span class="identity-waiting">'+waiting+' waiting</span>' : '') + '</button>';
    }).join('');
    var authText=canEdit()?'Signed in as '+S.authMember.name+'. You can edit in your own view.':"Viewing "+member(S.me).name+"'s workspace · Read-only";
    var authButtons='<button class="btn small" data-act="signout">Sign out</button>';
    return '<section class="identity-strip" aria-label="Member view selector"><div class="identity-header"><strong>Viewing as:</strong><div class="identity-options">'+options+'</div>'+authButtons+'</div>'+
      '<p class="identity-note" id="auth-status">'+esc(authText)+'</p></section>';
  }

  function backToProjectsButton() {
    return '<button type="button" class="btn small back-to-projects" data-act="welcome"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 5-7 7 7 7M5 12h14"/></svg>Back to Projects</button>';
  }

  function footerHTML() {
    return "</main>" + '<footer class="foot"><span>GroupFlow · Project changes are saved.</span><div class="project-entry-actions">'+backToProjectsButton()+'<button type="button" class="btn small" data-act="startover">Start over</button></div></footer>';
  }

  function welcomeHTML() {
    var records=recentProjects();
    var rows=records.map(function(p){return '<div class="recent-project"><strong>'+esc(p.name)+'</strong><a class="btn small" href="'+esc(projectURL(p.id))+'">Open</a></div>';}).join('');
    var clearButton=records.length?'<button type="button" class="btn small clear-history" data-act="clearhistory"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M9 6V4h6v2M5 6l1 14h12l1-14M10 10v6m4-6v6"/></svg>Clear History</button>':'';
    return '<div class="start"><header class="welcome-header"><h1>Welcome to GroupFlow</h1><p class="muted">A shared workspace for your team.</p></header><main id="main" tabindex="-1"><section class="panel"><button type="button" class="btn primary" data-act="newproject">Create New Project</button></section><section class="panel"><div class="recent-projects-header"><h2>Recent Projects</h2>'+clearButton+'</div>'+(records.length?'<div class="recent-projects">'+rows+'</div>':'<p class="muted recent-empty">No recent projects yet.</p>')+'</section></main></div>';
  }

  /* --- start --- */
  function startHTML() {
    var st = S.start, e = st.errors || {};
    var chips = st.members.map(function (n, i) {
      return '<span class="mchip"><span class="chip" style="background:' + PAL[i % PAL.length] + '" aria-hidden="true">' + esc(n.charAt(0).toUpperCase()) + "</span>" + esc(n) +
        '<button type="button" data-act="rmmember" data-i="' + i + '" aria-label="Remove ' + esc(n) + '">×</button></span>';
    }).join("");
    var agree = st.agreement.map(function (a, i) {
      return '<label><input type="checkbox" data-act="agree" data-i="' + i + '"' + (a.on ? " checked" : "") + "><span>" + esc(a.text) + "</span></label>";
    }).join("");
    return '<div class="start"><header style="padding:8px 0 18px">'+backToProjectsButton()+'<h1 style="margin-top:14px">Start a project in five minutes</h1>' +
      '<p class="muted" style="margin-top:8px">Set up who is on the team, when it is due, and the ground rules. Your team keeps using its chat and files; this page ties them together.</p></header>' +
      '<main id="main" tabindex="-1"><div class="setup-tip"><strong>Quick Guide · Get started</strong><p>1. Enter the project details and your own name and password.<br>2. Optionally add teammates as Pending members.<br>3. Create the project, then assign tasks or share member invitations. Demo data is optional.</p></div><div class="panel">' +
      '<label class="field">Project name<input type="text" data-bind="start.name" value="' + esc(st.name) + '"' + (e.name ? ' class="invalid" aria-invalid="true"' : "") + ">" + (e.name ? '<div class="err" role="alert">' + e.name + "</div>" : "") + "</label>" +
      '<label class="field">Deadline<input type="date" data-bind="start.deadline" value="' + esc(st.deadline) + '"' + (e.deadline ? ' class="invalid" aria-invalid="true"' : "") + ">" + (e.deadline ? '<div class="err" role="alert">' + e.deadline + "</div>" : "") + "</label>" +
      '<label class="field">Your name<input type="text" data-bind="start.creator_name" autocomplete="name" maxlength="100" value="'+esc(st.creator_name)+'">'+(e.creator_name?'<div class="err" role="alert">'+esc(e.creator_name)+'</div>':'')+'</label>'+
      '<label class="field">Your password<span class="hint">At least 8 characters. You will use this to sign in again.</span><input type="password" data-bind="start.password" autocomplete="new-password" minlength="8" maxlength="128" value="'+esc(st.password)+'">'+(e.password?'<div class="err" role="alert">'+esc(e.password)+'</div>':'')+'</label>'+
      '<div class="field" style="font-weight:600">Other team members (optional)<span class="hint" style="font-weight:400;color:var(--muted);font-size:15px;display:block">Add teammates by name. They can receive tasks immediately and activate their membership later using their own invitation.</span>' +
      '<div class="chips">' + chips + "</div>" +
      '<div class="addrow"><input type="text" id="memberInput" aria-label="Add a member" placeholder="Add a name" data-bind="start.input" value="' + esc(st.input) + '"><button type="button" class="btn" data-act="addmember">Add member</button></div>' +
      (e.members ? '<div class="err" role="alert">' + e.members + "</div>" : "") + "</div>" +
      '<fieldset class="agree" style="border:0;padding:0;margin:0 0 14px"><legend style="font-weight:600;margin-bottom:4px">Team agreement</legend><p class="muted small" style="margin-bottom:2px">Tick the rules your team will follow. They stay on the project page so nobody has to remember them.</p>' + agree + "</fieldset>" +
      '<button type="button" class="btn primary" style="width:100%;min-height:52px;font-size:19px" data-act="create">Create project</button>' +
      '<label class="field" style="margin:12px 0 0;font-weight:500"><input type="checkbox" data-act="demo" id="demo"'+(st.demo?' checked':'')+'> Load sample data for a demo (optional)</label><p class="muted small">Without sample data, the new project starts empty.</p></div></main></div>';
  }

  /* --- home --- */
  function homeHTML() {
    var p = S.project, me = member(S.me), T = p.tasks;
    var counts = { todo: 0, doing: 0, blocked: 0, done: 0 };
    T.forEach(function (t) { counts[t.status]++; });
    var blocked = T.filter(function (t) { return t.status === "blocked"; });
    var stalled = T.filter(isStalled);
    var waitingOnMe = blocked.filter(function (t) { return pendingOf(t).some(function (d) {return d.waitingOn === S.me;}); });
    var mine = T.filter(function (t) { return t.owner === S.me && t.status !== "done"; });

    var attention = "";
    waitingOnMe.forEach(function (t) {
      var mineDeps = pendingOf(t).filter(function(d){return d.waitingOn===S.me;});
      attention += '<div class="alert you"><strong>' + esc((member(t.owner)||{name:'A teammate'}).name) + ' is waiting on you</strong><div>' + esc(t.title) + ': ' + esc(mineDeps.map(function(d){return d.need;}).join('; ')) + '.</div>' +
        '<div class="actions"><button type="button" class="btn small" data-act="opentask" data-id="' + t.id + '">Open task</button></div></div>';
    });
    blocked.filter(function (t) { return pendingOf(t).length && !pendingOf(t).some(function(d){return d.waitingOn === S.me;}); }).forEach(function (t) {
      attention += '<div class="alert"><strong>' + esc((member(t.owner)||{name:'A teammate'}).name) + ' is waiting on ' + esc(pendingOf(t).map(function(d){var m=member(d.waitingOn);return m?m.name:'Unassigned';}).join(', ')) + '</strong><div>' + esc(t.title) + ' · ' + plural(pendingOf(t).length,'pending dependency') + ' (' + dayTxt(t.updated) + ').</div>' +
        '<div class="actions"><button type="button" class="btn small" data-act="opentask" data-id="' + t.id + '">Open task</button></div></div>';
    });
    stalled.forEach(function (t) {
      attention += '<div class="alert"><strong>No update for ' + plural(t.updated, "day") + "</strong><div>" + esc(t.title) + ", owned by " + esc(member(t.owner).name) + ".</div>" +
        '<div class="actions"><button type="button" class="btn small" data-act="opentask" data-id="' + t.id + '">Open task</button></div></div>';
    });
    if (!attention) attention = '<p class="calm">Nothing needs attention. Every task has an owner and nothing is blocked.</p>';

    var yours = mine.length ? '<div class="rows">' + mine.map(function (t) {
      return '<div class="row"><div class="grow"><button type="button" class="title" style="background:none;border:0;padding:0;font-weight:600;text-align:left;cursor:pointer" data-act="opentask" data-id="' + t.id + '">' + esc(t.title) + "</button>" +
        '<div class="muted small">' + STATUS[t.status] + (t.due ? " · due " + fmtDate(t.due) : "") + "</div></div></div>";
    }).join("") + "</div>" : '<p class="calm">You have no open tasks.</p>';

    var percent=T.length?Math.round(counts.done/T.length*100):0;
    var progressNote=!T.length?'No tasks yet. Add a task to start tracking progress.':counts.done===T.length?'All tasks completed!':'';
    var bar = ["done", "doing", "blocked", "todo"].map(function (s) { return counts[s] ? '<span class="seg-' + s + '" style="flex:' + counts[s] + ' 1 0%"></span>' : ""; }).join("");
    var team = p.members.map(function (m) {
      var open = T.filter(function (t) { return t.owner === m.id && t.status !== "done"; }).length;
      var done = T.filter(function (t) { return t.owner === m.id && t.status === "done"; }).length;
      var bl = T.filter(function (t) { return t.owner === m.id && t.status === "blocked"; }).length;
      return '<div class="row"><div>' + who(m) + '</div><div class="muted small">' + open + " open, " + done + " done" + (bl ? ", " + bl + " blocked" : "") + "</div></div>";
    }).join("");

    var links = p.links.map(function (l) {
      return '<div class="row"><div class="grow"><button type="button" class="resource-link" data-act="viewlink" data-id="' + l.id + '">' + esc(l.label) + '</button></div><span class="muted small">' + esc(l.kind || 'Link') + '</span></div>';
    }).join('');
    var linkForm = '<button type="button" class="btn small" style="margin-top:10px" data-act="togglelink">+ Add a link</button>';

    var latest = p.decisions.slice(0, 3).map(function (d) {
      var by = decisionAuthor(d);
      return '<div class="row"><div class="grow"><strong>' + esc(d.what) + '</strong><div class="muted small">' + esc(by) + ", " + ago(d.ago) + "</div></div></div>";
    }).join("");

    var agree = p.agreement.length ? "<ul style='margin:0;padding-left:20px'>" + p.agreement.map(function (a) { return "<li>" + esc(a) + "</li>"; }).join("") + "</ul>" : '<p class="calm">No rules were chosen.</p>';

    return '<div class="home-layout">' +
      '<div>' +
      '<section class="panel" aria-labelledby="h-att"><h2 id="h-att">Needs attention</h2>' + attention + "</section>" +
      '<section class="panel" aria-labelledby="h-you"><div class="panel-heading"><h2 id="h-you">For ' + esc(me.name) + '</h2><button type="button" class="btn small primary" data-act="newtask">+ Add Task</button></div>' + yours + "</section>" +
      '<section class="panel" aria-labelledby="h-prog"><div class="panel-heading"><h2 id="h-prog">Progress</h2><span class="progress-percent">'+percent+'% <span class="muted small">('+counts.done+'/'+T.length+')</span></span></div><div class="bar" role="img" aria-label="' + counts.done + " of " + T.length + ' tasks done, '+percent+'% complete">' + bar + "</div>" +
      '<div class="legend"><span><i class="seg-done" aria-hidden="true"></i>' + counts.done + ' done</span><span><i class="seg-doing" aria-hidden="true"></i>' + counts.doing + ' in progress</span><span><i class="seg-blocked" aria-hidden="true"></i>' + counts.blocked + ' blocked</span><span><i class="seg-todo" aria-hidden="true"></i>' + counts.todo + ' to do</span></div>'+
      (progressNote?'<p class="progress-note small muted">'+progressNote+'</p>':'')+'</section>'+
      activityHTML()+
      "</div><div>" +
      '<section class="panel" aria-labelledby="h-links"><h2 id="h-links">Where things live</h2><div class="rows">' + links + "</div>" + linkForm + "</section>" +
      '<section class="panel" aria-labelledby="h-dec"><h2 id="h-dec">Latest decisions</h2><div class="rows">' + latest + '</div><button type="button" class="btn small" style="margin-top:8px" data-act="nav" data-view="decisions">See all decisions</button></section>' +
      '<section class="panel" aria-labelledby="h-team"><h2 id="h-team">Team</h2><div class="rows">' + team + "</div></section>" +
      '<section class="panel" aria-labelledby="h-agree"><h2 id="h-agree">Team agreement</h2>' + agree + "</section>" +
      "</div></div>";
  }

  function activityHTML() {
    var labels={'project.created':'created project','project.renamed':'renamed project','project.deadline_changed':'changed project deadline',
      'project.agreement_changed':'updated team agreement','member.added':'added member','member.removed':'removed member',
      'member.edited':'edited member','member.activated':'activated membership','decision.created':'created decision',
      'decision.edited':'edited decision','decision.deleted':'deleted decision','resource.created':'created resource',
      'resource.edited':'edited resource','resource.deleted':'deleted resource','task.reassigned':'reassigned task',
      'decision.attachment_added':'attached file to decision','decision.attachment_replaced':'replaced decision attachment',
      'decision.attachment_removed':'removed decision attachment',
      'task.created':'created task','task.edited':'edited task','task.deleted':'deleted task','task.restored':'restored task',
      'blocker.added':'added blocker','blocker.resolved':'resolved blocker','blocker.reopened':'reopened blocker',
      'blocker.edited':'edited blocker','blocker.removed':'removed blocker'};
    var rows=(S.project.activities||[]).map(function(item){
      return '<div class="row"><div class="grow"><strong>'+esc(item.actor_name)+'</strong> '+esc(labels[item.action]||item.action)+': '+esc(item.subject)+
        (item.detail?'<div class="small">'+esc(item.detail)+'</div>':'')+'<div class="muted small"><time datetime="'+esc(item.created_at)+'">'+esc(new Date(item.created_at).toLocaleString('en-US'))+'</time></div></div></div>';
    }).join('');
    return '<section class="panel" id="activity-history"><h2>Activity History</h2><details class="guide-inline"><summary>View recent activity</summary><div class="rows" style="max-height:360px;overflow-y:auto">'+
      (rows||'<p class="calm">No activity yet.</p>')+'</div></details></section>';
  }

  /* --- project settings: editable after creation --- */
  function settingsDraft() {
    return {name:S.project.name,deadline:S.project.deadline,input:"",errors:{},removeId:null,reassignTo:""};
  }
  function settingsHTML() {
    var p=S.project, d=S.settings || (S.settings=settingsDraft()), e=d.errors||{};
    if(!canEdit())return '<div style="max-width:760px"><h2 style="margin-bottom:6px">Project Settings</h2><p class="muted small">Project details and team members.</p>'+
      '<section class="panel"><h3>Project details</h3><div class="detail-key">Project name</div><p>'+esc(p.name)+'</p><div class="detail-key">Deadline</div><p>'+esc(fmtDate(p.deadline))+'</p></section>'+
      '<section class="panel"><h3>Team members</h3><div class="rows">'+p.members.map(function(m){return '<div class="settings-member"><div>'+who(m)+' <span class="muted small">· '+(m.status==='pending'?'Pending':'Active')+'</span></div></div>';}).join('')+'</div></section></div>';
    var members=p.members.map(function(m){
      var count=p.tasks.filter(function(t){return t.owner===m.id;}).length;
      return '<div class="settings-member"><div>'+who(m)+' <span class="muted small">· '+(m.status==='pending'?'Pending':'Active')+' · '+plural(count,'active task')+'</span></div>'+
        '<div class="row-actions">'+(m.status==='pending'?'<button type="button" class="btn small" data-act="copyinvite" data-id="'+m.id+'">Copy Invite Link</button>':'')+'<button type="button" class="btn small" data-act="settingsedit" data-id="'+m.id+'">Edit</button><button type="button" class="settings-remove small" data-act="settingsremove" data-id="'+m.id+'" title="Remove member">Remove</button></div></div>';
    }).join('');
    var removal='';
    if(d.removeId) {
      var target=member(d.removeId);
      var others=p.members.filter(function(m){return m.id!==d.removeId;});
      var owned=p.tasks.concat(p.deletedTasks||[]).filter(function(t){return t.owner===d.removeId;}).length;
      var opts='<option value="">Choose a teammate</option>'+others.map(function(m){return '<option value="'+m.id+'"'+(d.reassignTo===m.id?' selected':'')+'>'+esc(m.name)+'</option>';}).join('');
      removal='<div class="settings-warning"><strong>Remove '+esc(target?target.name:'member')+'?</strong><p class="small">'+plural(owned,'task')+' assigned to this person will be reassigned, not deleted. Any dependencies waiting on this person will remain visible as Unassigned until updated.</p>'+
        '<label class="field">Reassign their tasks to<select class="f" id="settings-reassign">'+opts+'</select></label>'+
        (e.remove?'<div class="err">'+esc(e.remove)+'</div>':'')+
        '<div class="btns"><button class="btn primary small" type="button" data-act="settingsconfirmremove">Confirm removal</button><button class="btn small" type="button" data-act="settingscancelremove">Cancel</button></div></div>';
    }
    return '<div style="max-width:760px"><h2 style="margin-bottom:6px">Project Settings</h2><p class="muted small">Edit your project as your team changes. Existing tasks and decisions are preserved.</p>'+
      '<section class="panel"><h3 style="margin-bottom:12px">Project details</h3>'+
      '<label class="field">Project name<input type="text" id="settings-name" value="'+esc(d.name)+'"></label>'+
      '<label class="field">Deadline<input type="date" id="settings-deadline" value="'+esc(d.deadline)+'"></label>'+
      (e.details?'<div class="err" role="alert">'+esc(e.details)+'</div>':'')+
      '<button type="button" class="btn primary small" data-act="settingssave">Save changes</button></section>'+
      '<section class="panel"><h3 style="margin-bottom:10px">Team members</h3><p class="small muted">Pending members can receive tasks and blockers. Copy Invite Link creates a new invitation for that member and invalidates their previous link. Keep at least one active member.</p><div class="rows">'+members+'</div>'+
      '<div class="addrow" style="margin-top:14px"><input type="text" id="settings-new-member" placeholder="New member name" value="'+esc(d.input)+'" aria-label="New member name"><button class="btn small" type="button" data-act="settingsadd">Add member</button></div>'+
      (e.member?'<div class="err" role="alert">'+esc(e.member)+'</div>':'')+removal+'</section>'+
      '</div>';
  }
  function saveSettings() {
    var d=S.settings, name=d.name.trim();
    if(!name || !d.deadline) {d.errors.details='Enter a project name and deadline.';render();return;}
    changeProject('PATCH','',{name:name,deadline:d.deadline},function(){S.settings=settingsDraft();},'Project settings saved');
  }
  function addSettingsMember() {
    var d=S.settings,n=d.input.trim();
    if(!n) {d.errors.member='Enter a member name.';render();return;}
    if(S.project.members.some(function(m){return m.name.toLowerCase()===n.toLowerCase();})) {d.errors.member='This name is already in the team.';render();return;}
    changeProject('POST','/members',{name:n},function(){d.input='';d.errors={};},'Pending member added');
  }
  function editSettingsMember(id) {
    var m=member(id);
    showNotice('Edit member', 'Update this member’s name below.');
    var content=noticeRoot.querySelector('#notice-content');
    var label=document.createElement('label');label.className='field';label.textContent='Member name';
    var input=document.createElement('input');input.type='text';input.value=m.name;input.maxLength=100;input.id='edit-member-name';
    label.appendChild(input);content.appendChild(label);
    noticeAction=function(){
      var name=input.value.trim();
      if(!name){toast('Enter a member name.');return;}
      changeProject('PATCH','/members/'+id,{name:name},null,'Member updated');
    };
    noticeRoot.querySelector('[data-notice="confirm"]').textContent='Save member';
    var cancel=document.createElement('button');cancel.className='btn';cancel.type='button';cancel.dataset.notice='cancel';cancel.textContent='Cancel';
    noticeRoot.querySelector('.notice-actions').prepend(cancel);input.focus();
  }
  function removeSettingsMember() {
    var d=S.settings, id=d.removeId,to=d.reassignTo;
    if(S.project.members.length<=1) { d.removeId=null;toast('Cannot remove the last team member');return; }
    if(!to || to===id || !member(to)) {d.errors.remove='Choose another member to receive their tasks.';render();return;}
    var removedMember=member(id);
    var recipient=member(to);
    showNotice('Remove team member?', 'Remove '+(removedMember?removedMember.name:'this member')+' from the project?\n\nTheir tasks will be reassigned to '+(recipient?recipient.name:'the selected member')+'. This action cannot be undone.', function(){ completeSettingsMemberRemoval(id, to); }, 'Remove member');
  }
  function completeSettingsMemberRemoval(id, to) {
    var removedMember=member(id),recipient=member(to),wasCurrent=S.me===id;
    changeProject('DELETE','/members/'+id+'?reassign_to='+encodeURIComponent(to),undefined,function(){
      if(wasCurrent){S.me=to;rememberMember();}
      S.settings=settingsDraft();
    },(removedMember?removedMember.name:'Member')+' removed; tasks reassigned to '+recipient.name);
  }

  /* --- board --- */
  function cardHTML(t) {
    var o = member(t.owner), stalled = isStalled(t);
    var line = "";
    if (t.due && t.status !== "done") line += "<span>Due " + fmtDate(t.due) + "</span>";
    if (stalled) line += '<span class="badge">No update for ' + plural(t.updated, "day") + "</span>";
    var blockedInfo = t.status === "blocked" ? '<div class="small" style="margin-top:6px">' + blockedText(t) + '<div class="muted small">Blocked ' + dayTxt(t.updated) + '</div></div>' : "";
    var qa = "";
    if (t.status === "todo") qa = qbtn(t, "doing", "Start");
    else if (t.status === "doing") qa = qbtn(t, "done", "Mark done") + qbtn(t, "blocked", "I’m blocked");
    else if (t.status === "blocked") qa = qbtn(t, "doing", "Unblock");
    else qa = qbtn(t, "doing", "Reopen");
    return '<article class="card" style="border-left-color:' + o.color + '"><button type="button" class="title" data-act="opentask" data-id="' + t.id + '">' + esc(t.title) + "</button>" +
      '<div class="line">' + who(o) + line + "</div>" + blockedInfo + '<div class="qa">' + qa + "</div></article>";
  }
  function qbtn(t, to, label) { return '<button type="button" class="btn small" data-act="quick" data-id="' + t.id + '" data-to="' + to + '" aria-label="' + label + ": " + esc(t.title) + '">' + label + "</button>"; }

  function boardHTML() {
    var T = S.project.tasks.filter(function (t) { return S.filter === "all" || t.owner === S.me; });
    var cols = ORDER.map(function (s) {
      var items = T.filter(function (t) { return t.status === s; });
      var body = items.length ? items.map(cardHTML).join("") : '<div class="empty">' + (s === "blocked" ? "Nothing is blocked." : s === "done" ? "Nothing done yet." : "No tasks here.") + "</div>";
      return '<section class="col ' + s + '" aria-label="' + STATUS[s] + '"><h3><span>' + STATUS[s] + "</span><span>" + items.length + "</span></h3>" + body + "</section>";
    }).join("");
    return '<div class="filters"><div class="group" role="group" aria-label="Show tasks">' +
      '<button type="button" data-act="filter" data-f="all" aria-pressed="' + (S.filter === "all") + '">Everyone</button>' +
      '<button type="button" data-act="filter" data-f="mine" aria-pressed="' + (S.filter === "mine") + '">'+esc(member(S.me).name+"'s Tasks")+'</button></div>' +
      '<button type="button" class="btn primary" data-act="newtask">Add a task</button></div><div class="cols">' + cols + "</div>";
  }

  /* --- decisions --- */
  function editingAttachment() {
    var decision=S.project.decisions.find(function(d){return d.id===S.editDecisionId;});
    return decision?decision.attachment:null;
  }
  function decisionFileSize(size){return size<1024?size+' B':size<1024*1024?(size/1024).toFixed(1)+' KB':(size/(1024*1024)).toFixed(1)+' MB';}
  function attachmentStatus() {
    var f=S.dform,current=editingAttachment();
    return f.file?f.file.name+' · '+decisionFileSize(f.file.size):f.removeAttachment?'Attachment will be removed on save.':current?current.filename+' · '+decisionFileSize(current.size):'No attachment';
  }
  function decisionSelection(){
    var value=S.dform.by;
    return value==='team'?'team':Array.isArray(value)?value:value==='former'?[]:[value];
  }
  function decisionMemberOptions(){
    var selected=decisionSelection(),team=selected==='team';
    var choice=function(value,name,checked,disabled){return '<label class="decision-member-choice"><input type="checkbox" '+(disabled?'data-decision-former disabled':'data-decision-member')+' value="'+esc(value)+'"'+(checked?' checked':'')+'><span>'+esc(name)+'</span></label>';};
    return choice('team','The whole team',team,false)+S.project.members.map(function(m){return choice(m.id,m.name,!team&&selected.indexOf(m.id)>=0,false);}).join('')+
      (S.dform.former||[]).map(function(m){return choice('former',m.name+' (former member)',!team,true);}).join('');
  }
  function selectDecisionMember(input){
    var selected=decisionSelection();
    if(input.value==='team')selected=input.checked?'team':[];
    else{
      selected=selected==='team'?[]:selected.slice();
      selected=selected.filter(function(id){return id!==input.value;});
      if(input.checked)selected.push(input.value);
    }
    if(Array.isArray(selected)&&S.project.members.length&&S.project.members.every(function(m){return selected.indexOf(m.id)>=0;}))selected='team';
    S.dform.by=selected;
    app.querySelectorAll('[data-decision-member]').forEach(function(el){el.checked=selected==='team'?el.value==='team':selected.indexOf(el.value)>=0;});
    app.querySelectorAll('[data-decision-former]').forEach(function(el){el.checked=selected!=='team';});
  }
  function editDecision(id) {
    var decision=S.project.decisions.find(function(d){return d.id===id;});
    if(!decision)return;
    S.decisionModal=null;S.editDecisionId=id;
    S.dform={what:decision.what,why:decision.why,by:decision.by,former:(decision.deciders||[]).filter(function(m){return !m.id;}),external_link:decision.external_link,file:null,removeAttachment:false,errors:{}};
    renderDialog();go('decisions');
  }
  function saveDecision() {
    if(!canEdit()){showNotice('Read-only view','Select your own workspace to make changes.');return;}
    if(S.needsReload){loadProject();return;}
    var f=S.dform;
    if(!f.what.trim()){f.errors={what:'Write what was decided.'};render();return;}
    var link=(f.external_link||'').trim();
    if(link&&!/^https:\/\//i.test(link)){toast('External links must start with https://.');return;}
    var body={what:f.what.trim(),why:f.why.trim(),external_link:link};
    body.by=decisionSelection();
    if(Array.isArray(body.by)&&!body.by.length&&!(f.former||[]).length){toast('Select at least one member or The whole team.');return;}
    perform('Saving decision…',async function(){
      var saved=await api(projectPath('/decisions'+(S.editDecisionId?'/'+S.editDecisionId:'')),S.editDecisionId?'PATCH':'POST',body);
      // Keep the saved ID if a later attachment request fails, so retries edit rather than duplicate.
      S.editDecisionId=saved.id;
      try {
        if(f.file){var form=new FormData();form.append('file',f.file);await api(projectPath('/decisions/'+saved.id+'/attachment'),'PUT',form);}
        else if(f.removeAttachment)await api(projectPath('/decisions/'+saved.id+'/attachment'),'DELETE');
      } catch(error){
        error.message='The decision text and link were saved, but the attachment change failed. '+error.message;
        error.refreshDecision=true;
        try{applyProject(await api(projectPath()));}catch(reloadError){S.needsReload=true;}
        throw error;
      }
      try{return await api(projectPath());}
      catch(error){S.needsReload=true;error.message='The decision was saved, but the project could not be reloaded.';throw error;}
    },function(p){applyProject(p);S.editDecisionId=null;S.dform={what:'',why:'',by:'team',errors:{}};render();toast('Decision saved');});
  }
  function closeDecisionModal(){S.decisionModal=null;renderDialog();}
  function renderDecisionModal() {
    var modal=S.decisionModal,decision=S.project.decisions.find(function(d){return d.id===modal.id;});
    if(!decision){closeDecisionModal();return;}
    var attachment=decision.attachment,box=document.getElementById('dlg');
    box.hidden=false;
    box.innerHTML='<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="decision-title"'+(modal.preview?' style="max-width:900px"':'')+'><h2 id="decision-title">Decision details</h2>'+
      '<div class="detail-key">What did we decide?</div><p><strong>'+esc(decision.what)+'</strong></p>'+(decision.why?'<div class="detail-key">Why?</div><p>'+esc(decision.why)+'</p>':'')+
      '<p class="muted small">'+esc(decisionAuthor(decision))+' · '+esc(new Date(decision.created_at).toLocaleString('en-US'))+'</p>'+
      ((decision.external_link||attachment)?'<div class="decision-assets">'+
        (decision.external_link?'<a class="resource-link" id="decision-external-link" href="'+esc(decision.external_link)+'" target="_blank" rel="noopener noreferrer">Open external link</a>':'')+
        (attachment?'<div class="decision-attachment-info"><div class="detail-key">Attachment</div><p><strong>'+esc(attachment.filename)+'</strong> <span class="muted small">· '+decisionFileSize(attachment.size)+'</span></p><div class="row-actions"><button class="btn small" data-act="previewdecisionfile">Preview</button><a class="btn small" data-act="downloaddecisionfile" href="'+esc(attachment.url)+'?download=true" download>Download</a></div></div>':'')+'</div>':'')+
      (modal.preview&&attachment?(attachment.media_type.indexOf('image/')===0?'<p style="margin-top:14px"><img id="decision-image-preview" src="'+esc(attachment.url)+'" alt="'+esc(attachment.filename)+'" style="display:block;max-width:100%;max-height:65vh;object-fit:contain"></p>':'<pre id="decision-text-preview" style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:60vh;overflow:auto"></pre>'):'')+
      '<div class="btns decision-footer"><button class="btn small" data-act="editdecisionmodal">Edit decision</button><button class="btn small" data-act="closedecisionmodal">Close</button></div></div>';
    var text=box.querySelector('#decision-text-preview');if(text)text.textContent=modal.text||'';
    applyReadOnly();
  }
  function previewDecisionFile(){
    var modal=S.decisionModal,decision=S.project.decisions.find(function(d){return d.id===modal.id;});
    if(!decision||!decision.attachment)return;
    if(decision.attachment.media_type.indexOf('image/')===0){modal.preview=true;renderDecisionModal();return;}
    perform('Loading preview…',function(){return api(projectPath('/decisions/'+decision.id+'/attachment'),'GET',undefined,true);},function(text){
      modal.preview=true;modal.text=text;renderDecisionModal();
    });
  }
  function decisionAuthor(d) { return d.by_name||(d.by==='team'?'The team':(member(d.by)||{name:'Former member'}).name); }
  function decisionsHTML() {
    var f = S.dform, e = f.errors;
    return '<div class="grid2"><div><section class="panel" aria-labelledby="h-all"><h2 id="h-all">All decisions</h2>' +
      '<label class="field" style="margin-bottom:8px"><span class="sr">Search decisions</span><input type="text" id="dsearch" placeholder="Search decisions" value="' + esc(S.dsearch) + '"></label>' +
      '<div id="dlist" class="rows"></div></section></div>' +
      '<div><section class="panel" aria-labelledby="h-add"><h2 id="h-add">' + (S.editDecisionId ? 'Edit decision' : 'Write down a decision') + '</h2>' +
      '<label class="field">What did we decide?<input type="text" data-bind="dform.what" value="' + esc(f.what) + '"' + (e.what ? ' class="invalid" aria-invalid="true"' : "") + ">" + (e.what ? '<div class="err" role="alert">' + e.what + "</div>" : "") + "</label>" +
      '<label class="field">Why? <span class="hint">Optional. One sentence helps later.</span><textarea data-bind="dform.why">' + esc(f.why) + "</textarea></label>" +
      '<div class="decision-assets"><label class="field">External Link <span class="hint">Optional · HTTPS</span><input type="url" data-bind="dform.external_link" value="'+esc(f.external_link||'')+'" placeholder="https://..."></label>'+
      '<div class="field" style="font-weight:600">Attach File <span class="hint small muted" style="display:block;font-weight:400">Optional · PNG, JPG, WebP, MD, TXT · 5 MB max</span></div>'+
      '<input type="file" id="decision-file" aria-label="Decision attachment" accept=".png,.jpg,.jpeg,.webp,.md,.txt" hidden><div class="row-actions"><button type="button" class="btn small" data-act="choosefile">Choose file</button><button type="button" class="btn small" data-act="removeattachment"'+((f.file||editingAttachment())&&!f.removeAttachment?'':' hidden')+'>Remove</button></div>'+
      '<p class="muted small decision-file-status" id="decision-file-status">'+esc(attachmentStatus())+'</p></div>'+
      '<fieldset class="decision-members"><legend>Decided by</legend><div class="decision-member-options">'+decisionMemberOptions()+'</div></fieldset>'+
      '<button type="button" class="btn primary" data-act="adddecision">' + (S.editDecisionId ? 'Save changes' : 'Save decision') + '</button>' + (S.editDecisionId ? '<button type="button" class="btn" data-act="canceleditdecision">Cancel editing</button>' : '') + '</section></div></div>';
  }
  function renderDList() {
    var box = document.getElementById("dlist");
    if (!box) return;
    var q = S.dsearch.trim().toLowerCase();
    var items = S.project.decisions.filter(function (d) { return !q || (d.what + " " + d.why).toLowerCase().indexOf(q) > -1; });
    box.innerHTML = items.length ? items.map(function (d) {
      var by = decisionAuthor(d);
      return '<div class="row"><div class="grow"><strong>' + esc(d.what) + "</strong>" + (d.why ? "<div>" + esc(d.why) + "</div>" : "") + '<div class="muted small">' + esc(by) + ", " + ago(d.ago) + (d.attachment?' · Attachment: '+esc(d.attachment.filename):'')+(d.external_link?' · External link':'')+'</div></div><div class="row-actions"><button type="button" class="btn small" data-act="viewdecision" data-id="'+d.id+'">Details</button><button type="button" class="btn small" data-act="editdecision" data-id="' + d.id + '">Edit</button><button type="button" class="btn small" data-act="deletedecision" data-id="'+d.id+'">Delete</button></div></div>';
    }).join("") : '<p class="calm">' + (q ? "No decision matches “" + esc(S.dsearch) + "”." : "No decisions yet. Write the first one so nobody has to remember it.") + "</p>";
    applyReadOnly();
  }

  /* --- task dialog --- */
  function newDependency() { return { id: 'b' + (nextId++), waitingOn: '', need: '', resolved: false }; }
  function openDialog(mode, id, forceStatus) {
    S.lastFocus = document.activeElement;
    var t = id ? (mode === 'deleted' ? (S.project.deletedTasks || []).find(function(x){return x.id===id;}) : task(id)) : null;
    S.dialog = {
      mode: mode, id: id, errors: {}, focusBlocker: forceStatus === 'blocked',
      draft: t ? { title: t.title, owner: t.owner, status: forceStatus || t.status, due: t.due || '', blockers: blockersOf(t).map(function(b){return Object.assign({},b);}), newBlocker:false }
               : { title: '', owner: '', status: 'todo', due: '', blockers: [], newBlocker:false }
    };
    if (forceStatus === 'blocked' && !S.dialog.draft.blockers.length) S.dialog.draft.blockers.push(newDependency());
    renderDialog();
  }
  function closeDialog() {
    S.dialog = null; renderDialog();
    if (S.lastFocus && document.body.contains(S.lastFocus)) S.lastFocus.focus();
  }
  function renderDialog() {
    var box = document.getElementById('dlg');
    if(S.project&&!S.authMember){box.hidden=true;box.innerHTML='';return;}
    if(S.decisionModal){renderDecisionModal();return;}
    if (S.linkModal) { renderLinkModal(); return; }
    if (!S.dialog) { box.hidden = true; box.innerHTML = ''; return; }
    var D=S.dialog,d=D.draft,e=D.errors,ms=S.project.members,deleted=D.mode==='deleted';
    var ownerOpts = '<option value="">Choose an owner</option>' + ms.map(function(m){return '<option value="'+m.id+'"'+(d.owner===m.id?' selected':'')+'>'+esc(m.name)+'</option>';}).join('');
    var radios=ORDER.map(function(st){return '<label><input type="radio" name="status" value="'+st+'" data-bind="draft.status" data-rerender="1"'+(d.status===st?' checked':'')+'>'+STATUS[st]+'</label>';}).join('');
    var blockedFields='';
    if (d.status==='blocked') {
      var deps=d.blockers.map(function(b,i){
        var options='<option value="">Choose a teammate</option>'+ms.filter(function(m){return m.id!==d.owner;}).map(function(m){return '<option value="'+m.id+'"'+(b.waitingOn===m.id?' selected':'')+'>'+esc(m.name)+'</option>';}).join('');
        return '<div class="dep-row'+(b.resolved?' resolved':'')+'"><div class="dep-row-top"><strong>Dependency '+(i+1)+'</strong><div class="row-actions">'+
          '<button type="button" class="btn small" data-act="toggledep" data-bid="'+b.id+'">'+(b.resolved?'Reopen':'Mark resolved')+'</button>'+
          '<button type="button" class="btn small" data-act="removedep" data-bid="'+b.id+'">Remove</button></div></div>'+
          '<label class="field">Who are you waiting on?<span class="hint">Choose the teammate who needs to provide something before work can continue.</span><select class="f" data-dep="'+b.id+'" data-field="waitingOn">'+options+'</select></label>'+
          '<label class="field">What do you need from them?<span class="hint">For example: the final UI design or API response format.</span><input type="text" data-dep="'+b.id+'" data-field="need" value="'+esc(b.need)+'" placeholder="e.g. API response format"></label>'+
          '<div class="muted small">'+(b.resolved?'✓ Resolved':'Pending')+'</div></div>';
      }).join('');
      blockedFields='<section class="dep-focus"><h3>What is blocking this task?</h3><p class="muted small">Add each person you need something from; these dependencies are separate.</p>'+deps+
        '<button type="button" class="btn small" data-act="adddep">+ Add dependency</button>'+
        (D.mode==='edit'?'<div style="margin-top:12px"><button type="button" class="btn small" data-act="newblocker">Start new blocker</button> <span class="muted small">Explicitly clears the old dependencies and restarts the timer after saving.</span></div>':'')+
        (e.blockers?'<div class="err" role="alert">'+esc(e.blockers)+'</div>':'')+'</section>';
    }
    if (deleted||!canEdit()) {
      box.hidden=false;
      box.innerHTML='<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="dtitle"><h2 id="dtitle">'+(deleted?'Deleted task details':'Task details')+'</h2>'+
        '<div class="detail-key">Task</div><p><strong>'+esc(d.title)+'</strong></p><div class="detail-key">Owner</div><p>'+esc((member(d.owner)||{name:'Former member'}).name)+'</p>'+
        '<div class="detail-key">Status · Due date</div><p>'+esc(STATUS[d.status])+(d.due?' · '+fmtDate(d.due):' · No due date')+'</p>'+
        (d.status==='blocked'?'<div class="detail-key">Dependencies</div>'+blockedText({id:D.id,blockers:d.blockers}):'')+
        '<div class="btns">'+(deleted&&canEdit()?'<button type="button" class="btn primary" data-act="restoredeleted">Restore task</button>':'')+'<button type="button" class="btn" data-act="canceltask">Close</button></div></div>';
    } else {
      box.hidden=false;
      box.innerHTML='<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="dtitle"><h2 id="dtitle">'+(D.mode==='new'?'Add a task':'Edit task')+'</h2>'+
        '<label class="field">Task<input type="text" id="dTitle" data-bind="draft.title" value="'+esc(d.title)+'"'+(e.title?' class="invalid" aria-invalid="true"':'')+'>'+(e.title?'<div class="err" role="alert">'+e.title+'</div>':'')+'</label>'+
        blockedFields +
        '<label class="field">Owner<span class="hint">The one person responsible for doing this task</span><select class="f" data-bind="draft.owner">'+ownerOpts+'</select>'+(e.owner?'<div class="err" role="alert">'+esc(e.owner)+'</div>':'')+'</label>'+
        '<label class="field">Due date <span class="hint">Optional.</span><input type="date" data-bind="draft.due" value="'+esc(d.due)+'"></label>'+
        '<fieldset style="border:0;padding:0;margin:0"><legend style="font-weight:600">Status</legend><div class="radios">'+radios+'</div></fieldset>'+
        '<div class="btns"><button type="button" class="btn primary" data-act="savetask">'+(D.mode==='new'?'Add task':'Save task')+'</button><button type="button" class="btn" data-act="canceltask">Cancel</button>'+(D.mode==='edit'?'<button type="button" class="btn" data-act="deletetask">Delete task</button>':'')+'</div></div>';
    }
    if (!D.keepFocus) {var f=D.focusBlocker?box.querySelector('[data-field="waitingOn"]'):null; if(!f)f=box.querySelector('input,select,button'); if(f)f.focus();D.focusBlocker=false;}
    applyReadOnly();
  }
  function saveTask() {
    var D=S.dialog,d=D.draft,e={};
    if (!d.title.trim()) e.title='Enter a task name.';
    if (!d.owner) e.owner='Pick an owner. Every task needs one.';
    if (d.status==='blocked') {
      if (!d.blockers.length) e.blockers='Add at least one dependency.';
      else if (d.blockers.some(function(b){return (!b.waitingOn&&!(b.saved&&b.unassigned))||!b.need.trim()||b.waitingOn===d.owner;})) e.blockers='Each dependency needs another teammate and a description.';
    }
    if (Object.keys(e).length) {D.errors=e;renderDialog();return;}
    var body={title:d.title.trim(),owner_id:d.owner,status:d.status,due:d.due||null,
      blockers:d.status==='blocked'?d.blockers.map(function(b){
        var item={waiting_on_id:b.waitingOn||null,need:b.need.trim(),resolved:b.resolved};
        if(b.saved&&!d.newBlocker)item.id=b.id;
        return item;
      }):[]};
    if(D.mode!=='new')body.new_blocker=d.newBlocker&&d.status==='blocked';
    changeProject(D.mode==='new'?'POST':'PATCH','/tasks'+(D.mode==='new'?'':'/'+D.id),body,
      function(){closeDialog();},d.newBlocker?'New blocker started':D.mode==='new'?'Task added':'Task saved');
  }
  function trashHTML() {
    var arr=S.project.deletedTasks||[];
    return '<section class="panel"><h2>Deleted Tasks</h2><p class="muted small">Tasks here are excluded from progress. Select any task to inspect its details, then restore it if needed.</p>'+
      (arr.length?'<div class="trash-grid">'+arr.map(function(t){
        return '<article class="trash-card"><div class="detail-key">Deleted task</div><button type="button" class="resource-link" data-act="opendeleted" data-id="'+t.id+'">'+esc(t.title)+'</button>'+
        '<div class="muted small">'+esc((member(t.owner)||{name:'Former member'}).name)+' · '+esc(STATUS[t.status])+'</div>'+
        (t.due?'<div class="muted small">Due '+fmtDate(t.due)+'</div>':'')+
        '<div class="row-actions"><button type="button" class="btn small" data-act="opendeleted" data-id="'+t.id+'">View details</button><button type="button" class="btn small primary" data-act="restoretask" data-id="'+t.id+'">Restore</button></div></article>';
      }).join('')+'</div>':'<p class="calm">No deleted tasks.</p>')+'</section>';
  }
  function openLinkModal(id) {
    var l=id?S.project.links.find(function(x){return x.id===id;}):null;
    S.linkModal={id:id||null,edit:!l,label:l?l.label:'',url:l?(l.url||''):'',kind:l?(l.kind||'Link'):'Link',error:''};
    renderDialog();
  }
  function closeLinkModal() {S.linkModal=null;renderDialog();}
  function renderLinkModal() {
    var d=S.linkModal,box=document.getElementById('dlg');
    if(!canEdit())d.edit=false;
    var kindOptions=['Link','Chat','Files','Code'].map(function(k){return '<option value="'+k+'"'+(d.kind===k?' selected':'')+'>'+k+'</option>';}).join('');
    box.hidden=false;
    box.innerHTML='<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="linktitle"><h2 id="linktitle">'+(!d.id?'Add a resource':d.edit?'Edit resource':'Resource details')+'</h2>'+
      (d.edit?'<label class="field">Resource name<input type="text" data-linkfield="label" value="'+esc(d.label)+'"></label><label class="field">URL<input type="url" data-linkfield="url" value="'+esc(d.url)+'" placeholder="https://..."></label><label class="field">Type<select class="f" data-linkfield="kind">'+kindOptions+'</select></label>':
      '<div class="detail-key">Name</div><p><strong>'+esc(d.label)+'</strong></p><div class="detail-key">Type</div><p>'+esc(d.kind)+'</p><div class="detail-key">Address</div><p style="overflow-wrap:anywhere">'+(d.url?'<a href="'+esc(d.url)+'" target="_blank" rel="noopener noreferrer">'+esc(d.url)+'</a>':'No URL provided')+'</p>')+
      (d.error?'<div class="err" role="alert">'+esc(d.error)+'</div>':'')+
      '<div class="btns">'+(d.edit?'<button type="button" class="btn primary" data-act="savelinkmodal">Save resource</button>':'<button type="button" class="btn primary" data-act="editlinkmodal">Edit</button>')+
      (d.id?'<button type="button" class="btn" data-act="removelinkmodal">Remove</button>':'')+
      '<button type="button" class="btn" data-act="closelinkmodal">Close</button></div></div>';
    var first=box.querySelector('input,button');if(first)first.focus();
    applyReadOnly();
  }
  /* ---------- events ---------- */
  function setBound(el) {
    var path = el.getAttribute("data-bind").split("."), v = el.value;
    if (path[0] === "start") S.start[path[1]] = v;
    else if (path[0] === "dform") S.dform[path[1]] = v;
    else if (path[0] === "lform") S.lform[path[1]] = v;
    else if (path[0] === "draft" && S.dialog) S.dialog.draft[path[1]] = v;
  }
  document.addEventListener("input", function (ev) {
    var el = ev.target;
    if(S.settings) {
      if(el.id==="settings-name")S.settings.name=el.value;
      if(el.id==="settings-deadline")S.settings.deadline=el.value;
      if(el.id==="settings-new-member")S.settings.input=el.value;
      if(el.id==="settings-reassign")S.settings.reassignTo=el.value;
    }
    if (el.id === "dsearch") { S.dsearch = el.value; renderDList(); return; }
    if (el.hasAttribute('data-linkfield') && S.linkModal) { S.linkModal[el.getAttribute('data-linkfield')]=el.value;return; }
    if (el.hasAttribute('data-dep') && S.dialog) {var dep=S.dialog.draft.blockers.find(function(b){return b.id===el.getAttribute('data-dep');});if(dep)dep[el.getAttribute('data-field')]=el.value;return;}
    if (el.getAttribute && el.getAttribute("data-bind") && el.type !== "radio") setBound(el);
  });
  document.addEventListener("change", function (ev) {
    var el = ev.target;
    if(el.hasAttribute('data-decision-member')){selectDecisionMember(el);return;}
    if(el.id==='decision-file'){
      var file=el.files[0];
      if(file&&(file.size>5*1024*1024||!(/\.(png|jpe?g|webp|md|txt)$/i).test(file.name))){el.value='';S.dform.file=null;toast('Choose a PNG, JPG, WebP, MD or TXT file up to 5 MB.');}
      else{S.dform.file=file||null;if(file)S.dform.removeAttachment=false;}
      document.getElementById('decision-file-status').textContent=attachmentStatus();
      var remove=app.querySelector('[data-act="removeattachment"]');remove.hidden=!((S.dform.file||editingAttachment())&&!S.dform.removeAttachment);
      return;
    }
    if (el.hasAttribute('data-linkfield') && S.linkModal) S.linkModal[el.getAttribute('data-linkfield')]=el.value;
    if (el.hasAttribute('data-dep') && S.dialog) {var dep=S.dialog.draft.blockers.find(function(b){return b.id===el.getAttribute('data-dep');});if(dep)dep[el.getAttribute('data-field')]=el.value;}
    if (el.getAttribute("data-bind")) {
      setBound(el);
      if(el.getAttribute('data-bind')==='draft.owner'&&S.dialog&&S.dialog.draft.status==='blocked'){
        S.dialog.keepFocus=true;renderDialog();S.dialog.keepFocus=false;return;
      }
      if (el.getAttribute("data-rerender")) { if (S.dialog) { if (S.dialog.draft.status === 'blocked' && !S.dialog.draft.blockers.length) S.dialog.draft.blockers.push(newDependency()); S.dialog.errors = {}; S.dialog.keepFocus = true; renderDialog(); S.dialog.keepFocus = false; var r = S.dialog.draft.status==='blocked' ? document.querySelector('#dlg [data-field="waitingOn"]') : document.querySelector('#dlg input[name="status"]:checked'); if (r) r.focus(); } }
    }
    if(el.id==="settings-reassign" && S.settings)S.settings.reassignTo=el.value;
    var act = el.getAttribute("data-act");
    if (act === "demo") { S.start.demo = el.checked; }
    if (act === "me") { S.me = el.value; render(); var m = document.getElementById("me"); if (m) m.focus(); }
    if (act === "agree") { S.start.agreement[+el.getAttribute("data-i")].on = el.checked; }
  });
  document.addEventListener("keydown", function (ev) {
    if(S.busy){ev.preventDefault();return;}
    if (!noticeRoot.hidden) return;
    if (ev.key === "Escape" && S.decisionModal) { ev.preventDefault(); closeDecisionModal(); }
    else if (ev.key === "Escape" && S.linkModal) { ev.preventDefault(); closeLinkModal(); }
    else if (ev.key === "Escape" && S.dialog) { ev.preventDefault(); closeDialog(); }
    if (ev.key === "Enter" && ev.target.id === "settings-new-member") { ev.preventDefault(); addSettingsMember(); }
    if (ev.key === "Enter" && ev.target.id === "memberInput") { ev.preventDefault(); addMember(); }
  });

  function addMember() {
    var n = (S.start.input || "").trim();
    if (!n) return;
    if(n.toLowerCase()===S.start.creator_name.trim().toLowerCase()){S.start.errors={members:'Your name is already included as the creator.'};render();return;}
    if (S.start.members.some(function (m) { return m.toLowerCase() === n.toLowerCase(); })) { S.start.errors = { members: n + " is already on the team." }; render(); return; }
    S.start.members.push(n); S.start.input = ""; S.start.errors = {}; render();
    var i = document.getElementById("memberInput"); if (i) i.focus();
  }
  function createProject() {
    var st = S.start, e = {};
    if (!st.name.trim()) e.name = "Enter a project name.";
    if (!st.deadline) e.deadline = "Choose the deadline.";
    else if (daysLeft(st.deadline) < 0) e.deadline = "Choose a date in the future.";
    if(!st.creator_name.trim())e.creator_name='Enter your name.';
    if(st.password.length<8||!st.password.trim())e.password='Choose a password with at least 8 characters.';
    if(st.members.some(function(n){return n.toLowerCase()===st.creator_name.trim().toLowerCase();}))e.members='Your name is already included as the creator.';
    st.errors = e;
    if (Object.keys(e).length) { render(); var bad = document.querySelector("[aria-invalid], .err"); if (bad && bad.scrollIntoView) bad.scrollIntoView({ block: "center" }); return; }
    perform('Creating project…',function(){
      return api('', 'POST', {name:st.name.trim(),deadline:st.deadline,creator_name:st.creator_name.trim(),password:st.password,members:st.members,
        demo:st.demo,agreement:st.agreement.filter(function(a){return a.on;}).map(function(a){return a.text;})});
    },function(p){
      S.authMember=p.authenticated_member;applyProject(p);S.me=S.authMember.id;rememberMember();S.filter='all';S.settings=settingsDraft();
      go('home');toast(st.demo?'Demo project created with sample data':'Project created — add your first task');
      resetStart();
      showFirstGuide();
    });
  }

  app.addEventListener('submit',function(ev){
    if(ev.target.id==='member-login-form'){ev.preventDefault();if(!S.busy)signIn();}
  });
  app.addEventListener("click", function (ev) {
    if(S.busy)return;
    var b = ev.target.closest("[data-act]");
    if (!b || b.tagName === "SELECT" || b.tagName === "INPUT") return;
    var act = b.getAttribute("data-act"), id = b.getAttribute("data-id");
    if(act==='welcome'){location.assign(location.pathname);return;}
    if((sessionCheckPending||sessionCheckInFlight)&&(WRITE_ACTIONS.indexOf(act)>=0||act==='signout')){toast('Checking your session…');return;}
    if(act==='clearhistory'){
      showNotice('Clear recent projects?','This will remove the project list from this browser only. Your projects and their data will not be deleted.',function(){
        try {localStorage.removeItem('groupflow.recentProjects');}
        catch(error){showNotice('Unable to clear history','Browser storage is unavailable. Please try again.');return;}
        render();toast('Recent projects cleared');
      },'Clear History');
      return;
    }
    if(act==='newproject'){resetStart();go('start');return;}
    if(act==='shareproject'){shareProject();return;}
    if(WRITE_ACTIONS.indexOf(act)>=0&&!canEdit()){showNotice('Read-only view','Sign in and select your own member view to make changes.');return;}
    if(act==='activate'){activateInvitation();return;}
    if(act==='retryinvite'){loadInvitation();return;}
    if(act==='openproject'){S.invitation=null;S.inviteToken=null;location.hash='home';loadProject();return;}
    if(act==='copyinvite'){copyInvite(id);return;}
    if(act==='choosefile'){document.getElementById('decision-file').click();return;}
    if(act==='signout'){signOut();return;}
    if(act==='retryload'){loadProject();return;}
    if (act === "nav") { var targetView=b.getAttribute("data-view"); if(targetView==="settings")S.settings=settingsDraft(); go(targetView); }
    else if (act === "viewmember") { S.me = id; rememberMember(); render(); renderDialog(); var btn=app.querySelector('[data-act="viewmember"][data-id="'+id+'"]'); if(btn)btn.focus(); }
    else if (act === "opensettings") {S.settings=settingsDraft();go("settings");}
    else if (act === "settingssave") saveSettings();
    else if (act === "settingsadd") addSettingsMember();
    else if (act === "settingsedit") editSettingsMember(id);
    else if (act === "settingsremove") {if(S.project.members.length<=1){toast("Cannot remove the last team member. A project needs at least one member.");return;}S.settings.removeId=id;S.settings.reassignTo="";S.settings.errors={};render();}
    else if (act === "settingscancelremove") {S.settings.removeId=null;S.settings.errors={};render();}
    else if (act === "settingsconfirmremove") removeSettingsMember();
    else if (act === "addmember") addMember();
    else if (act === "rmmember") { S.start.members.splice(+b.getAttribute("data-i"), 1); S.start.errors = {}; render(); }
    else if (act === "create") createProject();
    else if (act === "startover") {
      showNotice('Start over?','This will permanently delete the current project and all its tasks, decisions, and resources.',function(){
        perform('Deleting project…',function(){return api(projectPath(),'DELETE');},function(){forgetRecentProject(currentProjectId);clearProject();toast('Project deleted');});
      },'Start over');
    }
    else if (act === "filter") { S.filter = b.getAttribute("data-f"); render(); var nb = document.querySelector('[data-f="' + S.filter + '"]'); if (nb) nb.focus(); }
    else if (act === "newtask") openDialog("new");
    else if (act === "opentask") openDialog("edit", id);
    else if (act === "quick") {
      var to = b.getAttribute("data-to");
      if (to === "blocked") { openDialog("edit", id, "blocked"); return; }
      changeProject('PATCH','/tasks/'+id,{status:to},null,to==='done'?'Marked done':b.textContent==='Unblock'?'Unblocked':'Moved to '+STATUS[to]);
    }
    else if (act === "link" || act === "viewlink") openLinkModal(id);
    else if (act === "togglelink") openLinkModal(null);
    else if (act === "showhelp") { ev.preventDefault();showQuickGuide(false); }
    else if (act === "editlink") openLinkModal(id);
    else if (act === "viewdecision") {S.decisionModal={id:id,preview:false,text:null};renderDialog();}
    else if (act === "editdecision") editDecision(id);
    else if (act === "removeattachment") {S.dform.file=null;S.dform.removeAttachment=true;render();}
    else if (act === "canceleditdecision") { S.editDecisionId=null; S.dform={what:"",why:"",by:"team",errors:{}};render(); }
    else if (act === "opendeleted") openDialog('deleted',id);
    else if (act === "restoretask") { changeProject('POST','/tasks/'+id+'/restore',undefined,null,'Task restored'); }
    else if (act === "deletedecision") {
      showNotice('Delete decision?','This decision will be permanently deleted.',function(){
        changeProject('DELETE','/decisions/'+id,undefined,function(){
          if(S.editDecisionId===id){S.editDecisionId=null;S.dform={what:'',why:'',by:'team',errors:{}};}
        },'Decision deleted');
      },'Delete');
    }
    else if (act === "adddecision") {
      saveDecision();
    }
  });
  document.getElementById('dlg').addEventListener('click',function(ev){
    if(S.busy)return;
    var b=ev.target.closest('[data-act]');
    if(ev.target.id==='dlg'){if(S.decisionModal)closeDecisionModal();else if(S.linkModal)closeLinkModal();else closeDialog();return;}
    if(!b)return;
    var act=b.getAttribute('data-act');
    if(WRITE_ACTIONS.indexOf(act)>=0&&!canEdit())return;
    if(S.decisionModal){
      if(act==='closedecisionmodal')closeDecisionModal();
      else if(act==='previewdecisionfile')previewDecisionFile();
      else if(act==='editdecisionmodal')editDecision(S.decisionModal.id);
      return;
    }
    if(S.linkModal) {
      var ld=S.linkModal;
      if(act==='closelinkmodal')closeLinkModal();
      else if(act==='editlinkmodal'){ld.edit=true;renderLinkModal();}
      else if(act==='savelinkmodal'){
        if(!ld.label.trim()){ld.error='Enter a resource name.';renderLinkModal();return;}
        if(ld.url.trim()&&!/^https?:\/\//i.test(ld.url.trim())){ld.error='Enter a URL starting with https:// or http://.';renderLinkModal();return;}
        changeProject(ld.id?'PATCH':'POST','/resources'+(ld.id?'/'+ld.id:''),{label:ld.label.trim(),url:ld.url.trim(),kind:ld.kind},
          function(){closeLinkModal();},'Resource saved');
      }
      else if(act==='removelinkmodal'){showNotice('Remove resource?', 'This resource will be removed from Where Things Live.', function(){
        changeProject('DELETE','/resources/'+ld.id,undefined,function(){closeLinkModal();},'Resource removed');
      }, 'Remove');}
      return;
    }
    if(!S.dialog)return;
    if(act==='savetask')saveTask();
    else if(act==='canceltask')closeDialog();
    else if(act==='deletetask'){
      showNotice('Delete task?', 'Move this task to Deleted Tasks? You can restore it later.', function(){
        changeProject('DELETE','/tasks/'+S.dialog.id,undefined,function(){closeDialog();},'Task moved to Deleted Tasks');
      }, 'Move to Deleted Tasks');
    }
    else if(act==='restoredeleted'){
      changeProject('POST','/tasks/'+S.dialog.id+'/restore',undefined,function(){closeDialog();},'Task restored');
    }
    else if(act==='adddep'){S.dialog.draft.blockers.push(newDependency());S.dialog.keepFocus=true;renderDialog();S.dialog.keepFocus=false;}
    else if(act==='removedep'){S.dialog.draft.blockers=S.dialog.draft.blockers.filter(function(d){return d.id!==b.getAttribute('data-bid');});S.dialog.keepFocus=true;renderDialog();S.dialog.keepFocus=false;}
    else if(act==='toggledep'){
      var dep=S.dialog.draft.blockers.find(function(d){return d.id===b.getAttribute('data-bid');});
      if(dep)dep.resolved=!dep.resolved;
      S.dialog.keepFocus=true;renderDialog();S.dialog.keepFocus=false;
    }
    else if(act==='newblocker'){
      showNotice('Start a new blocker?', 'This will replace the current dependencies and restart the blocked timer when you save.', function(){
        S.dialog.draft.blockers=[newDependency()];S.dialog.draft.newBlocker=true;S.dialog.keepFocus=true;renderDialog();S.dialog.keepFocus=false;
      }, 'Start new blocker');
    }
  });

  resetStart();
  currentProjectId=new URL(location.href).searchParams.get('project');
  try {
    S.me=localStorage.getItem('groupflow.memberId');
  } catch(error) { /* Opening a project URL also works without browser storage. */ }
  render();
  if(currentProjectId&&location.hash.indexOf('#invite=')===0){S.inviteToken=location.hash.slice(8);loadInvitation();}
  else if(currentProjectId)loadProject();
})();
