/* School interface and authenticated session controls. */
(function () {
    'use strict';
    window.schoolUi = { enabled: true };
    var allowed = ['cPermanentUsers', 'cActivityMonitor', 'cSettings', 'cAccessProviders', 'cAuditLogs', 'cDynamicDetails'];
    function escape(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
            return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
        });
    }
    function filterRows(items) {
        var result = [], header;
        (items || []).forEach(function (row) {
            if (row.rowType) { header = row; return; }
            if (row.id && !row.column1 && !row.column2) { if (row.id !== 'cNetworkOverview') result.push(row); return; }
            var columns = Object.keys(row).map(function (key) { return row[key]; }).filter(function (column) {
                return column && allowed.indexOf(column.controller) !== -1;
            });
            if (!columns.length) return;
            if (header) { result.push(header); header = null; }
            var filtered = {};
            columns.forEach(function (column, i) { filtered['column' + (i + 1)] = column; });
            result.push(filtered);
        });
        return result;
    }
    function request(endpoint, params) {
        return new Promise(function (resolve, reject) {
            Ext.Ajax.request({url:'/cake4/rd_cake/' + endpoint + '.json', method:'GET', params:params,
                schoolRaw:true,
                success:function (response) {
                    try { var data = JSON.parse(response.responseText); if (!data.success) throw new Error('API rejected'); resolve(data); }
                    catch (error) { reject(error); }
                }, failure:reject});
        });
    }
    // SQL accounting timestamps are UTC; never interpret them as browser local time.
    function accountingTime(value) {
        if (!value) return NaN;
        var text = String(value).replace(' ', 'T');
        if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(text)) text += 'Z';
        return Date.parse(text);
    }
    function duration(seconds) {
        seconds = Math.max(0, Math.floor(seconds));
        return [Math.floor(seconds/3600), Math.floor(seconds%3600/60), seconds%60]
            .map(function (n) { return String(n).padStart(2, '0'); }).join(':');
    }
    function tickSessions() {
        document.querySelectorAll('[data-school-seconds]').forEach(function (cell) {
            var elapsed = Math.max(0, (Date.now() - Number(cell.dataset.schoolAnchor))/1000);
            cell.textContent = duration(Number(cell.dataset.schoolSeconds) + elapsed);
        });
    }
    function bytes(value) {
        var amount = Math.max(0, Number(value) || 0);
        var units = ['B','KB','MB','GB','TB'];
        var index = 0;
        while (amount >= 1024 && index < units.length-1) { amount /= 1024; index++; }
        return amount.toLocaleString('th-TH', {maximumFractionDigits:index ? 2 : 0})+' '+units[index];
    }
    function trafficRanking(rows) {
        var users = new Map();
        (rows || []).forEach(function (row) {
            if (!row.username) return;
            var user = users.get(row.username) || {username:row.username,upload:0,download:0};
            if (row.traffic != null) {
                user.total = (user.total || 0) + row.traffic;
            } else {
                // RADIUS input is traffic received by the NAS from the client (upload).
                user.upload += Math.max(0, Number(row.acctinputoctets) || 0);
                user.download += Math.max(0, Number(row.acctoutputoctets) || 0);
                user.total = user.upload + user.download;
            }
            users.set(row.username,user);
        });
        return Array.from(users.values()).filter(function (user) { return user.total > 0; })
            .sort(function (a,b) { return b.total-a.total || a.username.localeCompare(b.username); });
    }
    function combineUsage(responses) {
        var first = responses[0].data;
        var result = {query_info:Object.assign({},first.query_info),summary:Object.assign({},first.summary),graph:{items:[]},top:[]};
        var slots = new Map(), users = new Map();
        result.summary.realm = 'ALL REALMS';
        ['data_in','data_out','data_total','online'].forEach(function (key) { result.summary[key] = 0; });
        responses.forEach(function (response) {
            var data = response.data;
            ['data_in','data_out','data_total','online'].forEach(function (key) { result.summary[key] += Number(data.summary[key]) || 0; });
            (data.graph.items || []).forEach(function (row) {
                var slot = slots.get(row.id) || Object.assign({},row,{data_in:0,data_out:0,data_total:0});
                ['data_in','data_out','data_total'].forEach(function (key) { slot[key] += Number(row[key]) || 0; });
                slots.set(row.id,slot);
            });
            (data.top || []).forEach(function (row) {
                var user = users.get(row.username) || Object.assign({},row,{data_in:0,data_out:0,data_total:0});
                ['data_in','data_out','data_total'].forEach(function (key) { user[key] += Number(row[key]) || 0; });
                users.set(row.username,user);
            });
        });
        result.graph.items = Array.from(slots.values()).sort(function (a,b) { return a.id-b.id; });
        result.top = Array.from(users.values()).sort(function (a,b) { return b.data_total-a.data_total; }).slice(0,20);
        return {success:true,data:result};
    }
    function requestUsage(params) {
        var endpoint = 'data-usages-new/usage-for-realm-new';
        if (params.type !== 'realm' || Number(params.username) > 0) return request(endpoint,params);
        // The legacy ALL REALMS response references an unset realm name.
        // Use its supported individual-realm responses without changing the backend.
        return request('realms/index-cloud',{cloud_id:params.cloud_id,all_option:false}).then(function (data) {
            var realms = (data.items || []).filter(function (realm) { return Number(realm.id) > 0; });
            if (!realms.length) throw new Error('No accessible realms');
            return Promise.all(realms.map(function (realm) {
                return request(endpoint,Object.assign({},params,{username:realm.id,realm_id:realm.id}));
            }));
        }).then(combineUsage);
    }
    function refreshDataUsage() {
        if (document.hidden || !window.schoolUi.enabled) return;
        Ext.ComponentQuery.query('pnlDataUsage').forEach(function (panel) {
            var controller = panel.getController();
            if (!controller || controller.schoolUsageBound) return;
            controller.schoolUsageBound = true;
            controller.fetchStats = function () {
                if (panel.destroyed || panel.schoolUsageLoading) return;
                var realm = panel.down('#duCmbRealm'), date = panel.down('#dtDate'), timezone = panel.down('cmbTimezones');
                var realmId = realm.getValue();
                if (this.getUsageType() === 'realm') this.setUsername(realmId || 0);
                var params = {cloud_id:Ext.getApplication().getCloudId(),span:this.getSpan(),day:date.getRawValue(),
                    timezone_id:timezone.getValue(),realm_id:realmId,type:this.getUsageType(),username:this.getUsername()};
                var me = this;
                panel.schoolUsageLoading = true;
                requestUsage(params).then(function (data) {
                    if (!panel.destroyed) me.paintScreen(data.data);
                }).catch(function () {
                    if (!panel.destroyed) panel.setLoading('ไม่สามารถโหลดข้อมูลได้ กรุณากดรีเฟรช');
                }).then(function () {
                    panel.schoolUsageLoading = false;
                    panel.schoolUsageUpdated = Date.now();
                    if (!panel.destroyed) panel.setLoading(false);
                });
            };
        });
        Ext.ComponentQuery.query('pnlDataUsage').forEach(function (panel) {
            if (panel.isVisible(true) && Date.now()-(panel.schoolUsageUpdated || 0) >= 5000) panel.getController().fetchStats();
        });
    }
    var wifiGroups = {
        'Radius-Student': ['นักเรียน', '#50bc98'],
        'Radius-Student-VIP': ['นักเรียน VIP', '#e9a127'],
        'Radius-Teacher': ['ครู', '#9879ce']
    };
    function wifiGroup(name) {
        return wifiGroups[name] || [name, '#8592a3'];
    }
    function wifiStatus(rows) {
        var groups = new Map(Object.keys(wifiGroups).map(function (name) { return [name, 0]; }));
        rows.forEach(function (row) { groups.set(row.group, (groups.get(row.group) || 0) + 1); });
        var offset = 0, stops = [], legend = '';
        groups.forEach(function (count, name) {
            var group = wifiGroup(name), next = offset + count;
            if (count) stops.push(group[1]+' '+(offset / rows.length * 100)+'% '+(next / rows.length * 100)+'%');
            legend += '<span style="color:'+group[1]+'">● '+escape(group[0])+' '+count+'</span>';
            offset = next;
        });
        return '<div class="school-donut" style="background:'+(stops.length ? 'conic-gradient('+stops.join(',')+')' : '#eaf0f6')+
            '"><div><strong>'+rows.length+'</strong><span>เซสชัน Wi-Fi ออนไลน์</span></div></div><div class="school-legend">'+legend+'</div>';
    }
    function render(node, users, nas, profiles, sessions) {
        var u = {};
        (users.items || []).forEach(function (row) {
            Object.keys(row).forEach(function (key) {
                if (row[key] && row[key].controller === 'cPermanentUsers') u = row[key];
            });
        });
        var total = Number(u.total || 0), online = Number(u.online || 0);
        var usesFortiGate = Object.prototype.hasOwnProperty.call(users, 'fortiGateWifi');
        var rows = usesFortiGate ? (users.fortiGateWifi || []).slice() : (sessions.items || []);
        var liveUnavailable = usesFortiGate && users.fortiGateWifi === null;
        var sessionsOnline = usesFortiGate ? (liveUnavailable ? '—' : rows.length) : sessions.totalCount;
        var cards = [[total,'บัญชีผู้ใช้','mint','fa-users'],[sessionsOnline,'เซสชัน Wi-Fi ออนไลน์','purple','fa-wifi'],
            [nas.totalCount ?? '—','NAS ที่กำหนดไว้','blue','fa-server'],[profiles.totalCount ?? '—','นโยบายผู้ใช้','peach','fa-sliders']];
        var html = '<header><small>NETWORK MANAGEMENT</small><h2>Dashboard</h2></header><div class="school-stats">';
        cards.forEach(function (card) {
            html += '<article class="school-stat '+card[2]+'"><strong>'+escape(card[0])+'</strong><span>'+card[1]+'</span><i class="fa '+card[3]+'" aria-hidden="true"></i></article>';
        });
        html += '</div><div class="school-panels"><section class="school-widget"><h3>'+(usesFortiGate ? 'สถานะเซสชัน Wi-Fi' : 'สถานะผู้ใช้')+'</h3>';
        if (usesFortiGate) {
            html += liveUnavailable ? '<p class="school-note">กำลังเชื่อมต่อ FortiGate อีกครั้ง</p>' : wifiStatus(rows);
        } else {
            var percent = total ? Math.min(100, Math.round(100 * online / total)) : 0;
            html += '<div class="school-donut" style="--online:'+percent+'%"><div><strong>'+online+' / '+total+
                '</strong><span>ออนไลน์ '+percent+'%</span></div></div><div class="school-legend"><span style="color:#50bc98">● ออนไลน์ '+online+
                '</span><span style="color:#8592a3">● ออฟไลน์ '+Math.max(0,total-online)+'</span></div>';
        }
        html += '</section><section class="school-widget"><h3>Traffic สะสมสูงสุดของเซสชันออนไลน์</h3><div class="school-traffic">';
        var ranking = trafficRanking(usesFortiGate ? rows.map(function (row) {
            return {username:row.username.toLowerCase(),traffic:row.traffic};
        }) : sessions.topTraffic);
        var trafficTotal = ranking.reduce(function (sum,user) { return sum+user.total; },0);
        ranking.slice(0,5).forEach(function (user,index) {
            var share = Math.round(user.total/trafficTotal*100);
            html += '<div class="school-traffic-row"><span class="school-traffic-rank">'+(index+1)+'</span><div class="school-traffic-detail"><div class="school-traffic-heading"><strong>'+escape(user.username)+'</strong><b>'+bytes(user.total)+'</b></div><div class="school-traffic-bar"><i style="width:'+share+'%"></i></div><div class="school-traffic-meta">'+
                (usesFortiGate ? '' : '↓ '+bytes(user.download)+' · ↑ '+bytes(user.upload)+' · ')+share+'%</div></div></div>';
        });
        if (!ranking.length) html += '<p class="school-empty">'+(liveUnavailable ? 'รอข้อมูล FortiGate' : 'ยังไม่มีเซสชันที่มีข้อมูล Traffic')+'</p>';
        html += '</div></section></div><section class="school-widget school-online"><h3>เซสชัน Wi-Fi ออนไลน์</h3><p class="school-note" data-school-refresh-error hidden>อัปเดตไม่สำเร็จ กำลังลองใหม่</p><div class="school-table-scroll"'+(usesFortiGate ? ' style="max-height:36rem;overflow:auto"' : '')+'><table><thead><tr><th>ชื่อผู้ใช้</th><th>IP ผู้ใช้</th>'+
            (usesFortiGate ? '<th>กลุ่ม</th><th>Traffic สะสม</th>' : '<th>IP NAS / FortiGate</th><th>เริ่มเชื่อมต่อ</th>')+'<th>เวลาที่ใช้งาน</th></tr></thead><tbody>';
        if (usesFortiGate) {
            rows.sort(function (a,b) { return a.duration-b.duration || a.ip.localeCompare(b.ip); });
            rows.forEach(function (row) {
                html += '<tr><td>'+escape(row.username)+'</td><td>'+escape(row.ip || '—')+'</td><td>'+escape(wifiGroup(row.group)[0])+
                    '</td><td>'+bytes(row.traffic)+'</td><td>'+duration(row.duration)+'</td></tr>';
            });
        } else {
            rows.forEach(function (row) {
                var seconds = Math.max(0, Number(row.acctsessiontime) || 0);
                var updated = accountingTime(row.acctupdatetime);
                var started = accountingTime(row.acctstarttime);
                var anchor = Number.isFinite(updated) ? updated : (Number.isFinite(started) ? started : Date.now());
                if (!Number.isFinite(updated) && Number.isFinite(started)) seconds = 0;
                var startLabel = Number.isFinite(started) ? new Date(started).toLocaleString('th-TH', {
                    year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false
                }) : row.acctstarttime;
                html += '<tr><td>'+escape(row.username)+'</td><td>'+escape(row.framedipaddress || '—')+'</td><td>'+escape(row.nasipaddress || '—')+'</td><td>'+escape(startLabel)+'</td><td data-school-seconds="'+seconds+'" data-school-anchor="'+anchor+'">'+duration(seconds + Math.max(0,(Date.now()-anchor)/1000))+'</td></tr>';
            });
        }
        if (!rows.length) html += '<tr><td colspan="5" class="school-empty">'+(liveUnavailable ? 'รอข้อมูล FortiGate' : 'ยังไม่มีเซสชันออนไลน์')+'</td></tr>';
        var previousTable = node.querySelector('.school-table-scroll');
        var scrollTop = previousTable ? previousTable.scrollTop : 0;
        var scrollLeft = previousTable ? previousTable.scrollLeft : 0;
        node.innerHTML = html + '</tbody></table></div></section>';
        var table = node.querySelector('.school-table-scroll');
        table.scrollTop = scrollTop;
        table.scrollLeft = scrollLeft;
    }
    function sessionSettings(grid, record) {
        if (!record) { Ext.Msg.alert('ตั้งเวลา Session','กรุณาเลือก Profile ก่อน'); return; }
        var cloud = Ext.getApplication().getCloudId();
        var form = Ext.create('Ext.form.Panel', {
            bodyPadding:24,defaults:{labelAlign:'top',anchor:'100%',margin:'0 0 18 0'},
            layout:'anchor',items:[
                {xtype:'numberfield',name:'session_amount',fieldLabel:'ระยะเวลาต่อการเข้าสู่ระบบ',
                    value:8,minValue:1,maxValue:168,allowDecimals:false,allowBlank:false},
                {xtype:'combobox',name:'session_unit',fieldLabel:'หน่วยเวลา',value:'hours',
                    store:{fields:['value','label'],data:[{value:'minutes',label:'นาที'},{value:'hours',label:'ชั่วโมง'}]},
                    queryMode:'local',editable:false,forceSelection:true,allowBlank:false,
                    displayField:'label',valueField:'value',listeners:{change:function (field,unit) {
                        field.up('form').down('[name=session_amount]').setMaxValue(unit === 'minutes' ? 10080 : 168);
                    }}},
                {xtype:'component',html:'ครบเวลาระบบจะให้เข้าสู่ระบบใหม่ การเปลี่ยนเวลามีผลในการ login ครั้งถัดไป'}
            ]
        });
        var win = Ext.create('Ext.window.Window', {
            title:'ตั้งเวลา Session — '+record.get('name'),width:Math.min(460,window.innerWidth-32),
            modal:true,resizable:false,layout:'fit',items:form,
            buttons:[{text:'ยกเลิก',handler:function () {win.close();}},
                {text:'บันทึก',disabled:true,itemId:'saveSession',handler:function (button) {
                    if (!form.getForm().isValid()) return;
                    button.disable();
                    var params = form.getForm().getValues();
                    params.id = record.getId(); params.cloud_id = cloud; params.school_session_settings = '1';
                    Ext.Ajax.request({url:'/cake4/rd_cake/profiles/simple_edit.json',method:'POST',params:params,
                        success:function (response) {
                            var result;
                            try {result = JSON.parse(response.responseText);} catch (_) {}
                            if (!result || !result.success) {
                                button.enable(); Ext.Msg.alert('บันทึกไม่สำเร็จ',escape(result && result.message || 'กรุณาลองใหม่')); return;
                            }
                            win.close(); grid.getStore().reload();
                        },failure:function () {button.enable(); Ext.Msg.alert('บันทึกไม่สำเร็จ','ไม่สามารถเชื่อมต่อระบบได้');}
                    });
                }}]
        });
        win.show(); form.setLoading(true);
        request('profiles/simple_view',{profile_id:record.getId(),cloud_id:cloud}).then(function (result) {
            if (win.destroyed) return;
            var seconds = Number(result.data.school_session_timeout) || 28800;
            var hours = seconds % 3600 === 0;
            form.down('[name=session_unit]').setValue(hours ? 'hours' : 'minutes');
            form.down('[name=session_amount]').setValue(hours ? seconds/3600 : Math.ceil(seconds/60));
            form.setLoading(false); win.down('#saveSession').enable();
        }).catch(function () {
            if (win.destroyed) return;
            win.close(); Ext.Msg.alert('โหลดข้อมูลไม่สำเร็จ','กรุณาเปิดการตั้งเวลาใหม่อีกครั้ง');
        });
    }
    function renameUser(grid) {
        var selected=grid.getSelectionModel().getSelection();
        if (selected.length !== 1) {Ext.Msg.alert('เปลี่ยนชื่อผู้ใช้','เลือกผู้ใช้หนึ่งคน');return;}
        var record=selected[0], old=record.get('username'), cloud=Ext.getApplication().getCloudId();
        var form=Ext.create('Ext.form.Panel',{bodyPadding:20,layout:'anchor',defaults:{anchor:'100%',labelAlign:'top',margin:'0 0 14 0'},items:[
            {xtype:'displayfield',fieldLabel:'ชื่อเดิม',value:escape(old)},
            {xtype:'textfield',name:'username',fieldLabel:'ชื่อผู้ใช้ใหม่',value:old,allowBlank:false,minLength:2,maxLength:64,
                regex:/^[A-Za-z0-9][A-Za-z0-9._@+-]{1,63}$/,regexText:'ใช้ภาษาอังกฤษ ตัวเลข และ . _ @ + - โดยไม่มีช่องว่าง'}
        ]});
        var win=Ext.create('Ext.window.Window',{title:'เปลี่ยนชื่อผู้ใช้',modal:true,width:Math.min(500,window.innerWidth-32),layout:'fit',items:form,
            buttons:[{text:'ยกเลิก',handler:function(){win.close();}},{text:'เปลี่ยนชื่อ',handler:function(button){
                if (!form.getForm().isValid()) return;
                var name=form.down('[name=username]').getValue();
                if (name===old) {Ext.Msg.alert('เปลี่ยนชื่อผู้ใช้','กรุณาระบุชื่อใหม่');return;}
                Ext.Msg.confirm('ยืนยันเปลี่ยนชื่อ',escape(old)+' → '+escape(name),function(answer){
                    if(answer!=='yes'||win.destroyed)return;
                    button.disable();win.setLoading(true);
                    Ext.Ajax.request({url:'/cake4/rd_cake/permanent-users/edit-basic-info.json',method:'POST',params:{
                        cloud_id:cloud,id:record.getId(),school_rename:'1',old_username:old,username:name
                    },success:function(response){
                        var result;try{result=JSON.parse(response.responseText);}catch(_){}
                        if(win.destroyed)return;
                        win.setLoading(false);button.enable();
                        if(!result||!result.success){Ext.Msg.alert('เปลี่ยนชื่อไม่สำเร็จ',escape(result&&result.message||'กรุณาตรวจสอบข้อมูลและสิทธิ์'));return;}
                        // Close stale editor tabs: they still contain the previous username.
                        Ext.ComponentQuery.query('pnlPermanentUser').forEach(function(panel){
                            if(String(panel.pu_id)===String(record.getId()) && panel.closable) panel.close();
                        });
                        win.close();grid.getSelectionModel().deselectAll();grid.getStore().reload();
                        Ext.Msg.alert('เปลี่ยนชื่อสำเร็จ','ใช้ชื่อ '+escape(result.username)+' เข้าสู่ระบบด้วยรหัสผ่านเดิม');
                    },failure:function(){if(!win.destroyed){win.setLoading(false);button.enable();Ext.Msg.alert('ตรวจสอบผล','การเชื่อมต่อขัดข้อง กรุณาโหลดรายชื่อใหม่เพื่อตรวจสอบก่อนลองอีกครั้ง');}}});
                });
            }}]});win.show();
    }
    function bulkUserSettings(grid) {
        var records = grid.getSelectionModel().getSelection().slice();
        if (!records.length) { Ext.Msg.alert('แก้ไขผู้ใช้','กรุณาติ๊กเลือกผู้ใช้ก่อน'); return; }
        if (records.length > 500) { Ext.Msg.alert('แก้ไขผู้ใช้','เลือกได้ครั้งละไม่เกิน 500 คน'); return; }
        var cloud = Ext.getApplication().getCloudId();
        var items = [{xtype:'component',html:'เลือก '+records.length+' คน — ติ๊กเฉพาะค่าที่ต้องการเปลี่ยน ช่องอื่นจะคงค่าเดิม'}];
        [
            ['realm_id','Realm',{xtype:'cmbRealm',allOption:false}],
            ['profile_id','Profile',{xtype:'cmbProfile'}],
            ['session_limit','จำนวนอุปกรณ์พร้อมกัน',{xtype:'numberfield',value:0,minValue:0,maxValue:20,allowDecimals:false,afterSubTpl:'<div>0 = ไม่จำกัด</div>'}]
        ].forEach(function (spec) {
            items.push({xtype:'checkbox',boxLabel:'เปลี่ยน '+spec[1],itemId:'change_'+spec[0],listeners:{change:function (box,value) {
                var field = box.up('form').down('[name='+spec[0]+']'); field.setDisabled(!value);
            }}});
            items.push(Ext.apply({name:spec[0],fieldLabel:spec[1],disabled:true,allowBlank:false},spec[2]));
        });
        items.push({xtype:'component',html:'เลือกทั้งหมดใช้เฉพาะรายการในหน้าปัจจุบัน การเปลี่ยนนี้ไม่สั่งตัดการเชื่อมต่อทันที และจะใช้ในการตรวจสอบสิทธิ์ครั้งถัดไป'});
        var form = Ext.create('Ext.form.Panel',{bodyPadding:20,layout:'anchor',defaults:{anchor:'100%',labelAlign:'top',margin:'0 0 10 0'},items:items});
        var win = Ext.create('Ext.window.Window',{title:'แก้ไขผู้ใช้ที่เลือก ('+records.length+' คน)',width:Math.min(500,window.innerWidth-32),modal:true,layout:'fit',items:form,
            buttons:[{text:'ยกเลิก',handler:function () {win.close();}},{text:'บันทึก',handler:function (button) {
                if (!form.getForm().isValid()) return;
                var params = {cloud_id:cloud,school_bulk_edit:'1',ids:JSON.stringify(records.map(function (r) {return r.getId();}))};
                var labels=[];
                ['realm_id','profile_id','session_limit'].forEach(function (name) {
                    if (!form.down('#change_'+name).getValue()) return;
                    var field=form.down('[name='+name+']');params[name]=field.getValue();
                    labels.push(escape(field.fieldLabel)+': '+escape(field.getRawValue()));
                });
                if (!labels.length) {Ext.Msg.alert('แก้ไขผู้ใช้','เลือกอย่างน้อยหนึ่งค่าที่ต้องการเปลี่ยน');return;}
                Ext.Msg.confirm('ยืนยันการแก้ไข','เปลี่ยนข้อมูลผู้ใช้ '+records.length+' คน<br>'+labels.join('<br>'),function (answer) {
                    if (answer !== 'yes' || win.destroyed) return;
                    button.disable();win.setLoading(true);
                    Ext.Ajax.request({url:'/cake4/rd_cake/permanent-users/edit-basic-info.json',method:'POST',params:params,
                        success:function (response) {
                            var result;try {result=JSON.parse(response.responseText);} catch (_) {}
                            if (win.destroyed) return;
                            win.setLoading(false);button.enable();
                            if (!result || !result.success) {Ext.Msg.alert('บันทึกไม่สำเร็จ',escape(result && result.message || 'กรุณาตรวจสอบสิทธิ์และข้อมูล'));return;}
                            win.close();grid.getSelectionModel().deselectAll();grid.getStore().reload();
                            Ext.Msg.alert('บันทึกสำเร็จ','บันทึกข้อมูลผู้ใช้ '+result.updated+' คนแล้ว');
                        },failure:function () {if (!win.destroyed) {win.setLoading(false);button.enable();Ext.Msg.alert('ตรวจสอบผลการบันทึก','การเชื่อมต่อขัดข้อง กรุณาโหลดรายการใหม่เพื่อตรวจสอบผลก่อนลองอีกครั้ง');}}
                    });
                });
            }}]});
        ['realm_id','profile_id'].forEach(function (name) {
            var store=form.down('[name='+name+']').getStore();store.getProxy().setExtraParam('cloud_id',cloud);store.load();
        });
        win.show();
    }
    function addUserFilters(grid) {
        if (grid.down("#userFilters")) return;
        var me = grid;
        function userFilterField(property, label, width) {
            var me = grid;
            return {
                xtype: 'textfield',
                itemId: 'userFilter-' + property,
                fieldLabel: label,
                emptyText: 'พิมพ์เพื่อค้นหา…',
                width: width,
                listeners: {
                    change: {
                        buffer: 350,
                        fn: function(field, value) {
                            if (!me.destroyed && !me.destroying) {
                                // Read the current value in case Clear ran during the delay.
                                setVisibleUserFilter(property, field.getValue(), 'like');
                            }
                        }
                    }
                }
            };
        }

        function setVisibleUserFilter(property, value, operator) {
            if (grid.clearingUserFilters) {
                return;
            }
            var id = 'visible-user-' + property;
            value = Ext.String.trim(value || '');
            if (value) {
                grid.store.addFilter({
                    id: id,
                    property: property,
                    operator: operator,
                    value: value
                });
            } else if (grid.store.getFilters().get(id)) {
                grid.store.removeFilter(id);
            }
        }
        // Keep common filters visible instead of requiring the column menu.
        me.addDocked({
            xtype: 'toolbar',
            dock: 'top',
            weight: 10,
            enableOverflow: true,
            itemId: 'userFilters',
            layout: { type: 'hbox', align: 'bottom' },
            defaults: { labelAlign: 'top', margin: '0 8 0 0' },
            items: [
                userFilterField('username', 'ค้นหา Username', 250),
                userFilterField('name', 'ชื่อ', 190),
                userFilterField('surname', 'นามสกุล', 190),
                userFilterField('realm', 'Realm', 190),
                userFilterField('profile', 'Profile', 190),
                {
                    xtype: 'combobox',
                    itemId: 'userFilter-admin_state',
                    fieldLabel: 'สถานะ',
                    width: 180,
                    queryMode: 'local',
                    editable: false,
                    forceSelection: true,
                    value: '',
                    store: [['', 'ทั้งหมด'], ['active', 'Active'],
                        ['suspended', 'Suspended'], ['terminated', 'Terminated'],
                        ['expired', 'Expired']],
                    listeners: {
                        change: function(field, value) {
                            setVisibleUserFilter('admin_state', value, 'eq');
                        }
                    }
                },
                {
                    xtype: 'button',
                    text: 'ล้างตัวกรอง',
                    iconCls: 'x-fa fa-times',
                    handler: function() {
                        // Clear column-menu filters too, so no hidden filter remains.
                        me.clearingUserFilters = true;
                        me.down('#userFilters').query('field').forEach(function(field) {
                            field.setValue('');
                        });
                        me.filters.clearFilters();
                        me.store.clearFilter();
                        me.clearingUserFilters = false;
                    }
                }
            ]
        });

    }
    function addActivityFilters(grid) {
        if (grid.down('#activityFilters')) return;
        var store = grid.getStore();
        var accounting = grid.isXType('gridRadaccts');
        function applyFilter(property, value) {
            if (grid.destroyed || grid.destroying || grid.schoolClearingActivityFilters) return;
            var id = 'visible-activity-' + property;
            value = Ext.String.trim(value || '');
            if (value) {
                store.addFilter({id:id,property:property,operator:'like',value:value});
            } else if (store.getFilters().get(id)) {
                store.removeFilter(id);
            }
        }
        var specs = [['username','Username'],['realm','Realm'],
            [accounting ? 'nasidentifier' : 'nasname','NAS']];
        if (accounting) {
            specs.push(['framedipaddress','IP ผู้ใช้'],['callingstationid','MAC']);
        } else {
            specs.push(['reply','ผลยืนยันตัวตน']);
        }
        var items = specs.map(function (spec) {
            return {
                xtype:'textfield',fieldLabel:spec[1],width:180,
                emptyText:'พิมพ์เพื่อค้นหา…',
                listeners:{change:{buffer:350,fn:function(field) {
                    if (!field.destroyed && !field.destroying) applyFilter(spec[0],field.getValue());
                }}}
            };
        });
        items.push({xtype:'button',text:'ล้างตัวกรอง',iconCls:'x-fa fa-times',handler:function() {
            grid.schoolClearingActivityFilters = true;
            grid.down('#activityFilters').query('field').forEach(function(field) {field.setValue('');});
            grid.filters.clearFilters();
            store.clearFilter();
            grid.schoolClearingActivityFilters = false;
        }});
        grid.addDocked({
            xtype:'toolbar',itemId:'activityFilters',dock:'top',weight:10,
            enableOverflow:true,layout:{type:'hbox',align:'bottom'},
            defaults:{labelAlign:'top',margin:'0 8 0 0'},items:items
        });
    }
    function populate() {
        document.querySelectorAll('.heading').forEach(function (heading) {
            if (heading.textContent.trim() === 'RADIUS optional' && heading.style.display !== 'none') {
                heading.style.setProperty('display', 'none', 'important');
            }
        });
        if (window.schoolUi.enabled) {
            Ext.ComponentQuery.query('gridPermanentUsers').forEach(function (grid) {
                if (grid.rendered && !grid.schoolPersonalColumnsReady) {
                    // Apply after saved grid state: older sessions hid these columns.
                    grid.schoolPersonalColumnsReady = true;
                    grid.getColumnManager().getColumns().forEach(function (column) {
                        if (column.dataIndex === 'name' || column.dataIndex === 'surname') {
                            column.setText(column.dataIndex === 'name' ? 'ชื่อ' : 'นามสกุล');
                            column.show();
                        }
                    });
                }
                addUserFilters(grid);
                if (grid.schoolBulkUsersReady) return;
                var toolbar=grid.getDockedItems('toolbar[dock="top"]')[0];
                var edit=grid.down('#edit');
                if (!toolbar || !edit) return;
                grid.schoolBulkUsersReady=true;
                var button=toolbar.add({xtype:'button',itemId:'schoolBulkUsers',text:'แก้ไขผู้ใช้ที่เลือก',disabled:true,
                    handler:function () {bulkUserSettings(grid);}});
                var rename=toolbar.add({xtype:'button',itemId:'schoolRenameUser',text:'เปลี่ยนชื่อผู้ใช้',disabled:true,handler:function(){renameUser(grid);}});
                var update=function () {
                    var count=grid.getSelectionModel().getSelection().length;
                    rename.setDisabled(count!==1 || edit.disabled);rename.setVisible(!edit.hidden);
                    button.setText('แก้ไขผู้ใช้ที่เลือก ('+count+')');
                    button.setDisabled(!count || edit.disabled);button.setVisible(!edit.hidden);
                };
                grid.getSelectionModel().on('selectionchange',update);
                edit.on({enable:update,disable:update,show:update,hide:update});update();
            });

            Ext.ComponentQuery.query('winPermanentUserAdd, pnlPermanentUserBasic').forEach(function (panel) {
                // Keep optional values in the form so editing preserves existing settings.
                panel.query('[name=static_ip], [name=mac_address], [name=extra_name], [name=extra_value], [name=site], [name=ppsk], cmbRealmVlans').forEach(function (field) {
                    if (!field.hidden) field.hide();
                });
                panel.query('component').forEach(function (component) {
                    if (component.html === 'RADIUS optional' && !component.hidden) component.hide();
                });
                if (panel.schoolDeviceLimitReady) return;
                var editing = panel.isXType('pnlPermanentUserBasic');
                var anchor = panel.down(editing ? '[name=profile_id]' : '[name=password]');
                if (!anchor || !anchor.ownerCt) return;
                var old = panel.down('[name=session_limit]');
                var value = old ? old.getValue() : 0;
                if (old) old.ownerCt.remove(old, true);
                panel.schoolDeviceLimitReady = true;
                anchor.ownerCt.insert(anchor.ownerCt.items.indexOf(anchor) + 1, {
                    xtype:'numberfield', name:'session_limit', fieldLabel:'จำนวนอุปกรณ์พร้อมกัน',
                    value:value || 0, minValue:0, maxValue:20, allowDecimals:false,
                    allowBlank:false, labelWidth:170, width:460,
                    afterSubTpl:'<div style="color:#718096;margin-top:5px">0 = ไม่จำกัด</div>'
                });
                panel.updateLayout();
            });
            Ext.ComponentQuery.query('pnlAddEditProfile').forEach(function (form) {
                if (form.schoolSessionStyled) return;
                form.schoolSessionStyled = true;
                form.setTitle(form.profileId ? 'แก้ไขชื่อ Profile' : 'สร้าง Profile');
                var name = form.down('[name=name]');
                if (name) name.setFieldLabel('ชื่อ Profile');
                var limits = form.items.getAt(1);
                if (limits) {
                    limits.query('field').forEach(function (field) { field.disable(); });
                    limits.hide();
                }
                var general = form.items.getAt(0);
                if (general) {
                    general.query('checkbox').forEach(function (field) { field.hide(); });
                    general.setHeight(110);
                }
                form.add({xtype:'hiddenfield',name:'school_profile_name_only',value:'1'});
                form.add({xtype:'hiddenfield',name:'school_session_policy',value:'1'});
                form.add({xtype:'hiddenfield',name:'school_session_timeout',value:28800});
                form.updateLayout();
                if (form.profileId) form.getController().loadProfileContent();
            });
            Ext.ComponentQuery.query('gridProfiles #fup, gridProfiles #advanced_edit, gridProfiles #profile_components').forEach(function (button) {
                if (!button.hidden) button.hide();
            });
            Ext.ComponentQuery.query('gridProfiles #edit').forEach(function (button) {
                if (button.getText() !== 'แก้ไขชื่อ') button.setText('แก้ไขชื่อ');
            });
            Ext.ComponentQuery.query('gridProfiles').forEach(function (grid) {
                if (grid.schoolSessionGrid) return;
                var toolbar = grid.getDockedItems('toolbar[dock="top"]')[0];
                if (!toolbar) return;
                grid.schoolSessionGrid = true;
                grid.getColumnManager().getColumns().forEach(function (column) {
                    if (column.dataIndex === 'profile_components' || column.dataIndex === 'for_system') column.hide();
                });
                if (grid.menu_grid) {
                    grid.menu_grid.hide();
                    grid.menu_grid.removeAll(true);
                }
                grid.getColumnManager().getColumns().forEach(function (column) {
                    if (!column.isXType('actioncolumn') || !column.items[1]) return;
                    column.items[1].iconCls = 'x-fa fa-clock';
                    column.items[1].tooltip = 'ตั้งเวลา Session';
                    column.items[1].handler = function (view,rowIndex,colIndex,item,event,record) {
                        event.stopEvent(); sessionSettings(grid,record);
                    };
                    grid.getView().refresh();
                });
                toolbar.add({xtype:'button',text:'ตั้งเวลา Session',itemId:'schoolSessionSettings',
                    glyph:Rd.config.icnClock || Rd.config.icnEdit,
                    handler:function () { sessionSettings(grid, grid.getSelectionModel().getSelection()[0]); }
                });
            });
            // Header controls remain instantiated so default-cloud selection keeps working.
            Ext.ComponentQuery.query('#cmbCloud, #btnSetupWizard').forEach(function (component) {
                if (!component.hidden) component.hide();
                var separator = component.nextSibling();
                if (separator && separator.isXType('tbseparator') && !separator.hidden) separator.hide();
            });
            Ext.ComponentQuery.query('gridRadaccts, gridRadpostauths').forEach(function (grid) {
                addActivityFilters(grid);
                if (grid.schoolThaiTimeReady) return;
                var toolbar = grid.getDockedItems('toolbar[dock="top"]')[0];
                if (!toolbar) return;
                grid.schoolThaiTimeReady = true;
                toolbar.add({xtype:'tbtext',text:'เวลาไทย (Asia/Bangkok, UTC+7)'});
            });
            // Activity Monitor requests Bangkok explicitly; keep original controls for compatibility.
            Ext.ComponentQuery.query('toolbar cmbTimezones#cmbTimezone').forEach(function (timezone) {
                if (!timezone.hidden) timezone.hide();
                [timezone.previousSibling(),timezone.nextSibling()].forEach(function (separator) {
                    if (separator && separator.isXType('tbseparator') && !separator.hidden) separator.hide();
                });
            });
            Ext.ComponentQuery.query('gridRadaccts #kick, gridRadaccts #close').forEach(function (button) {
                if (button.getItemId() === 'close') {
                    if (!button.hidden) button.hide();
                    return;
                }
                var text = 'ตัดการเชื่อมต่อ';
                if (button.getText() !== text) {
                    button.setText(text);
                    button.setTooltip('ส่ง Disconnect-Request ไป NAS เพื่อตัดการใช้งานจริง');
                }
            });
            Ext.ComponentQuery.query('pnlDashboard > toolbar > tbseparator').forEach(function (separator) {
                if (!separator.hidden) separator.hide();
            });
            Ext.ComponentQuery.query('pnlLogin').forEach(function (panel) {
                panel.getDockedItems().forEach(function (item) {
                    if (item.dock === 'bottom' && !item.hidden) item.hide();
                });
            });
            Ext.ComponentQuery.query('pnlLogin').forEach(function (panel) {
                if (!panel.hasCls('school-login-page')) panel.addCls('school-login-page');
            });
            Ext.ComponentQuery.query('#winLogin').forEach(function (card) {
                if (card.schoolLoginStyled) return;
                var form = card.down('form');
                if (!form) return;
                card.schoolLoginStyled = true;
                card.addCls('school-login-card');
                card.setWidth(Math.min(420, Math.max(280, window.innerWidth - 32)));
                card.setHeight(530);
                form.items.getAt(0).update('<div class="school-login-intro"><img src="resources/images/logo-edu.jpg" alt="ตราโรงเรียน"><span>SMART SCHOOL</span><h2>เข้าสู่ระบบจัดการ</h2></div>');
                form.items.getAt(1).update('<p class="school-login-description">จัดการผู้ใช้และเครือข่าย Wi-Fi ของโรงเรียน</p>');
                var username = form.down('#inpUsername');
                var password = form.down('#inpPassword');
                username.setFieldLabel('ชื่อผู้ใช้');
                username.setEmptyText('ชื่อผู้ใช้');
                password.setFieldLabel('รหัสผ่าน');
                password.setEmptyText('กรอกรหัสผ่าน');
                var button = form.down('button[type="submit"]');
                button.setText('เข้าสู่ระบบ');
                button.setWidth(card.getWidth() - 64);
                button.setMargin('16 10 0 10');
                card.updateLayout();
                card.center();
            });
            document.querySelectorAll('[id^="tbtext-"] h1').forEach(function (heading) {
                Array.from(heading.childNodes).forEach(function (node) {
                    if (node.nodeType === Node.TEXT_NODE && node.textContent.indexOf('RADIUSdesk') !== -1) {
                        node.textContent = node.textContent.replace('RADIUSdesk', 'โรงเรียนหนองบัวเเดงวิทยา WIFI');
                    }
                });
            });
            document.querySelectorAll('[id^="tbtext-"] img[alt="Logo"], img.school-organization-logo').forEach(function (logo) {
                var source = 'resources/images/logo-edu.jpg';
                if (logo.getAttribute('src') !== source) logo.setAttribute('src', source);
                if (!logo.classList.contains('school-organization-logo')) logo.classList.add('school-organization-logo');
                if (!logo.parentElement.classList.contains('school-brand')) logo.parentElement.classList.add('school-brand');
                if (logo.alt !== 'โลโก้โรงเรียน') logo.alt = 'โลโก้โรงเรียน';
            });
        }
        refreshDataUsage();
        refreshDashboards(false);
    }
    function refreshDashboards(force) {
        if (!window.schoolUi.enabled || document.hidden) return;
        document.querySelectorAll('[data-school-dashboard]').forEach(function (node) {
            if (node.schoolLoading || (!force && Date.now() - (node.schoolUpdated || 0) < 5000)) return;
            node.schoolLoading = true;
            var cloud = node.dataset.schoolDashboard;
            var details = node.schoolDetails || (node.schoolDetails = [{}, {}]);
            if (Date.now() - (node.schoolDetailTime || 0) >= 60000) {
                node.schoolDetailTime = Date.now();
                ['nas/index', 'profiles/index'].forEach(function (endpoint, index) {
                    request(endpoint,{cloud_id:cloud,limit:1,page:1,start:0}).then(function (result) {
                        details[index] = result;
                    }).catch(function () {});
                });
            }
            request('dashboard/users-items',{cloud_id:cloud,recent_accounting:'true'}).then(function (users) {
                if (Object.prototype.hasOwnProperty.call(users, 'fortiGateWifi')) {
                    if (node.isConnected) render(node,users,details[0],details[1],null);
                    return;
                }
                return request('radaccts/index',{cloud_id:cloud,only_connected:'true',recent_accounting:'true',limit:100,page:1,start:0,sort:'acctstarttime',dir:'DESC'}).then(function (sessions) {
                    if (node.isConnected) render(node,users,details[0],details[1],sessions);
                });
            }).catch(function () {
                var status = node.querySelector('[data-school-refresh-error]');
                if (status) status.hidden = false;
                else if (node.isConnected) node.textContent = 'ไม่สามารถโหลด Dashboard ได้ กำลังลองใหม่';
            }).then(function () {
                node.schoolUpdated = Date.now();
                node.schoolLoading = false;
            });
        });
    }

    var viewerPath = '/cake4/rd_cake/dashboard-viewer/';
    function startViewer(node) {
        var loading = false;
        function refresh(force) {
            if (loading || (document.hidden && force !== true)) return;
            loading = true;
            fetch(viewerPath + 'snapshot.json', {cache:'no-store'}).then(function (response) {
                if (response.status === 401) {
                    window.location.replace('/');
                    return null;
                }
                if (!response.ok) throw new Error('Dashboard unavailable');
                return response.json();
            }).then(function (data) {
                if (data) render(node,data.users,data.nas,data.profiles,null);
            }).catch(function () {
                var status = node.querySelector('[data-school-refresh-error]');
                if (status) status.hidden = false;
                else node.textContent = 'ไม่สามารถโหลด Dashboard ได้ กำลังลองใหม่';
            }).finally(function () { loading = false; });
        }
        refresh(true);
        setInterval(refresh, 5000);
        document.addEventListener('visibilitychange', refresh);
    }

    function install() {
        if (!window.Ext || !Ext.Ajax || !Ext.data || !Ext.data.Store || !Ext.form || !Ext.form.Basic) return false;
        var submit = Ext.form.Basic.prototype.submit;
        Ext.form.Basic.prototype.submit = function (options) {
            if (options && options.url === '/cake4/rd_cake/dashboard/authenticate.json' && options.success) {
                var onSuccess = options.success;
                options = Ext.apply({}, options);
                options.success = function (form, action) {
                    if (action.result.data && action.result.data.dashboardViewer === true) {
                        window.location.replace(viewerPath + 'overview');
                        return;
                    }
                    return onSuccess.apply(this, arguments);
                };
            }
            return submit.call(this, options);
        };
        Ext.Ajax.on('beforerequest', function (connection, options) {
            // Dashboard calculations deliberately continue receiving UTC timestamps.
            if (options.schoolRaw || !/\/(radaccts|radpostauths)\/index(?:-with-span)?\.json(?:\?|$)/.test(options.url || '')) return;
            var params = options.params;
            if (typeof params === 'string') params = Ext.Object.fromQueryString(params);
            options.params = Ext.apply({}, params || {});
            options.params.display_timezone = 'Asia/Bangkok';
        });
        var originalLoad = Ext.data.Store.prototype.load;
        Ext.data.Store.prototype.load = function () {
            var store = this;
            if (!store.schoolMenuBound && ['sMainUsers','sMainOther'].indexOf(store.getStoreId()) !== -1) {
                store.schoolMenuBound = true;
                store.on('load', function () {
                    if (!window.schoolUi.enabled) return;
                    var remove = [];
                    store.each(function (record) {
                        var rows = filterRows([record.getData()]);
                        if (!rows.length) { remove.push(record); return; }
                        Object.keys(record.getData()).forEach(function (key) {
                            if (/^column/.test(key)) record.set(key, rows[0][key] || null);
                        });
                    });
                    store.remove(remove);
                });
            }
            return originalLoad.apply(this, arguments);
        };
        var refreshTimer;
        Ext.Ajax.on('requestcomplete', function (connection, response, options) {
            if (options.schoolRaw) return;
            var method = String(options.method || 'GET').toUpperCase();
            if (method === 'GET' && !/\/(add|edit|delete|remove|enable|disable)[^/]*\.json/.test(options.url || '')) return;
            try { if (JSON.parse(response.responseText).success === false) return; } catch (error) { return; }
            clearTimeout(refreshTimer);
            refreshTimer = setTimeout(function () { refreshDashboards(true); }, 300);
        });
        setInterval(function () { tickSessions(); refreshDashboards(false); refreshDataUsage(); }, 1000);
        document.addEventListener('visibilitychange', function () {
            if (!document.hidden) { tickSessions(); refreshDashboards(true); }
        });
        Ext.Ajax.on('requestcomplete',function (connection, response, options) {
            if (!window.schoolUi.enabled || options.schoolRaw || !/\/dashboard\//.test(options.url)) return;
            var data;
            try { data = JSON.parse(response.responseText); } catch (error) { return; }
            if (!data.success) return;
            if (/nav-tree\.json/.test(options.url)) data.items = data.items.filter(function (item) {return item.id !== 'tabMainNetworks';});
            if (/users-items\.json|other-items\.json/.test(options.url)) data.items = filterRows(data.items);
            if (/utilities-items\.json/.test(options.url)) data.data = data.data.filter(function (item) {return ['btnDataUsage','btnTestRadius','btnRadstats','btnFreeradiusStats'].indexOf(item.itemId)!==-1;});
            if (/items-for\.json/.test(options.url)) {
                data.items = filterRows(data.items);
                var params = options.params || {};
                var cloud = params.cloud_id || Ext.getApplication().getCloudId();
                if (params.item_id === 'tabMainOverview' && cloud) data.items.unshift({xtype:'panel',title:'Dashboard',id:'schoolSummary',scrollable:true,border:false,html:'<div class="school-dashboard" data-school-dashboard="'+escape(cloud)+'">กำลังโหลด…</div>'});
            }
            // Client presentation adapter only; the server and HTTP payload are unchanged.
            response.responseText = JSON.stringify(data);
        });
        Ext.ClassManager.onCreated(function () {
            Ext.override(Ext.ClassManager.get('Rd.view.permanentUsers.gridPermanentUsers'), {
                selModel:{type:'checkboxmodel',mode:'MULTI',checkOnly:true}
            });
        }, null, 'Rd.view.permanentUsers.gridPermanentUsers');
        new MutationObserver(populate).observe(document.documentElement,{childList:true,subtree:true});
        populate();
        return true;
    }
    var viewer = document.getElementById('school-dashboard-viewer');
    if (viewer) startViewer(viewer);
    else if (!install()) { var timer = setInterval(function () {if (install()) clearInterval(timer);},10); }
}());
