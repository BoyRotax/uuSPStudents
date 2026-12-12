/* ระบบใบเสร็จรับเงินค่าเรียนพิเศษ (ใช้ร่วมกันใน sp_dashboard.html และ sp_report.html)
 *
 * SPReceipt.openSingle(student)  → กล่องยืนยันยอดเงิน/วิธีชำระ แล้วพิมพ์ ต้นฉบับ + สำเนา บน A4 1 แผ่น
 * SPReceipt.printMany(students)  → พิมพ์ใบเสร็จหลายคน (ต้นฉบับ) หน้าละ 2 ใบ
 *
 * ต้องโหลด SweetAlert2 ก่อนไฟล์นี้ และกำหนด SP_SCRIPT_URL หรือ scriptURL ไว้ (ใช้ดึงชื่อ/โลโก้ศูนย์)
 */
(function () {
    // ===== ตั้งค่าใบเสร็จ (แก้ได้ที่นี่) =====
    // เลขที่ใบเสร็จออกโดย Apps Script (ชีต SpecialReceipts) รันต่อเนื่องรายปี เช่น SP2569-0001
    const RECEIPT_TITLE = 'ใบเสร็จรับเงิน';
    const RECEIPT_SUBTITLE = 'ค่าเรียนพิเศษ';

    const THAI_MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
    const THAI_MONTHS_SHORT = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];

    let schoolName = 'ศูนย์พัฒนาเด็กเล็กเทศบาลเมืองทับกวาง (ป่าไผ่)';
    let schoolLogo = '';

    const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const money = n => Number(n || 0).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    // ---------- แปลงตัวเลขเป็นคำอ่านภาษาไทย ----------
    function readInt(numStr) {
        const digits = ['ศูนย์', 'หนึ่ง', 'สอง', 'สาม', 'สี่', 'ห้า', 'หก', 'เจ็ด', 'แปด', 'เก้า'];
        const places = ['', 'สิบ', 'ร้อย', 'พัน', 'หมื่น', 'แสน'];
        numStr = String(numStr).replace(/^0+/, '');
        if (!numStr) return '';
        if (numStr.length > 6) {
            const head = numStr.slice(0, numStr.length - 6), tail = numStr.slice(-6);
            return readInt(head) + 'ล้าน' + readInt(tail);
        }
        let out = '';
        const len = numStr.length;
        for (let i = 0; i < len; i++) {
            const d = parseInt(numStr[i], 10), pos = len - i - 1;
            if (d === 0) continue;
            if (pos === 1 && d === 1) out += 'สิบ';
            else if (pos === 1 && d === 2) out += 'ยี่สิบ';
            else if (pos === 0 && d === 1 && len > 1) out += 'เอ็ด';
            else out += digits[d] + places[pos];
        }
        return out;
    }

    function bahtText(amount) {
        const n = Math.round(Number(amount || 0) * 100);
        if (!n) return 'ศูนย์บาทถ้วน';
        const baht = Math.floor(n / 100), satang = n % 100;
        let s = baht ? readInt(String(baht)) + 'บาท' : '';
        s += satang ? readInt(String(satang)) + 'สตางค์' : 'ถ้วน';
        return s;
    }

    // ---------- ตัวช่วยอ่านข้อมูลจาก Sheet ----------
    function monthOf(s) {
        let v = String(s.PaymentMonth || '').replace(/'/g, '').trim();
        if (!v || v === '-') return '';
        if (v.includes('T') || /^\d{4}-\d{2}/.test(v)) {
            const d = new Date(v);
            if (!isNaN(d.getTime())) { let y = d.getFullYear(); if (y < 2500) y += 543; return `${THAI_MONTHS[d.getMonth()]} ${y}`; }
        }
        return v.replace(/\s+/g, ' ');
    }

    // คืนค่า Date ของวันที่ชำระ (รองรับ dd/mm/พ.ศ. และ ISO) หรือ null
    function payDateOf(s) {
        let v = String(s.PaymentDate || '').replace(/'/g, '').trim();
        if (!v || v === '-') return null;
        if (v.includes('/')) {
            const p = v.split(' ')[0].split('/');
            let y = parseInt(p[2], 10); if (y > 2400) y -= 543;
            const d = new Date(y, parseInt(p[1], 10) - 1, parseInt(p[0], 10));
            return isNaN(d.getTime()) ? null : d;
        }
        const d = new Date(v);
        return isNaN(d.getTime()) ? null : d;
    }

    const thaiDate = d => `${d.getDate()} ${THAI_MONTHS[d.getMonth()]} ${d.getFullYear() + 543}`;

    // รอบ 17:00-18:00 ราคา 500 บ. (ระเบียนเก่าใน Sheet บันทึกเป็น "(600 บ.)")
    function fixSlot(slot) { return String(slot || '').replace(/(17:00\s*-\s*18:00\s*)\(600\s*บ\.?\)/, '$1(500 บ.)'); }

    function priceOf(slot) {
        const s = fixSlot(slot);
        const m = s.match(/\((\d+)\s*บ/);
        if (m) return parseInt(m[1], 10);
        if (s.includes('400')) return 400;
        if (s.includes('500')) return 500;
        if (s.includes('600')) return 600;
        return 0;
    }

    // คีย์เดียวกับฝั่ง Apps Script: รหัสนักเรียน | รอบเวลา (ไม่รวมราคา) | เดือน
    function receiptKey(s) {
        const slot = String(s.TimeSlot || '').replace(/'/g, '').replace(/\(\s*\d+\s*บ\.?\s*\)/g, '').replace(/\s+/g, ' ').trim();
        return `${String(s.StudentId || '').trim()}|${slot}|${monthOf(s)}`;
    }

    function classText(s) {
        let c = s.ClassLevel || '-';
        if (s.Room && s.Room !== '-' && s.Room !== '') c += `/${s.Room}`;
        return c;
    }

    // ---------- สร้าง HTML ใบเสร็จ 1 ใบ (ครึ่ง A4) ----------
    function receiptHtml(s, opt) {
        const amount = Number(opt.amount);
        const d = opt.date || payDateOf(s) || new Date();
        const month = monthOf(s) || '-';
        const receiver = opt.receiver ? esc(opt.receiver) : '......................................';
        const box = on => `<span style="display:inline-block;width:12px;height:12px;border:1px solid #000;margin:0 4px 0 10px;text-align:center;line-height:11px;font-size:11px;vertical-align:-1px;">${on ? '✓' : ''}</span>`;
        const logo = schoolLogo ? `<img src="${esc(schoolLogo)}" style="position:absolute;left:0;top:0;width:58px;height:58px;object-fit:cover;border-radius:50%;">` : '';
        const nick = s.NickName ? ` (น้อง${esc(s.NickName)})` : '';

        return `<div class="spr-receipt">
            <div style="position:relative;min-height:58px;text-align:center;">${logo}
                <div style="position:absolute;right:0;top:0;border:1px solid #4f46e5;color:#4f46e5;border-radius:6px;padding:1px 10px;font-size:12px;font-weight:bold;">${esc(opt.copyLabel || 'ต้นฉบับ')}</div>
                <div style="font-size:16px;font-weight:bold;">${esc(schoolName)}</div>
                <div style="font-size:20px;font-weight:bold;color:#4f46e5;line-height:1.2;">${RECEIPT_TITLE}</div>
                <div style="font-size:13px;">${RECEIPT_SUBTITLE}</div>
            </div>
            <div style="display:flex;justify-content:space-between;font-size:13px;margin-top:6px;">
                <div>เลขที่: <b>${esc(opt.receiptNo || '-')}</b></div>
                <div>วันที่: <b>${thaiDate(d)}</b></div>
            </div>
            <div style="font-size:13px;line-height:1.8;margin-top:4px;">
                ได้รับเงินจาก: <b>ผู้ปกครองของ ${esc(s.FullName || '-')}${nick}</b><br>
                รหัสนักเรียน: <b>${esc(s.StudentId || '-')}</b> &nbsp;&nbsp; ระดับชั้น: <b>${esc(classText(s))}</b> &nbsp;&nbsp; ประเภท: <b>${esc(s.StudentType || '-')}</b>
            </div>
            <table class="spr-table">
                <thead><tr><th style="width:8%;">ลำดับ</th><th>รายการ</th><th style="width:22%;">จำนวนเงิน (บาท)</th></tr></thead>
                <tbody>
                    <tr><td style="text-align:center;">1</td>
                        <td>ค่าเรียนพิเศษ ประจำเดือน ${esc(month)}<br><span style="font-size:12px;">รอบเวลา: ${esc(fixSlot(s.TimeSlot) || '-')}</span></td>
                        <td style="text-align:right;">${money(amount)}</td></tr>
                    <tr><td colspan="2" style="text-align:right;font-weight:bold;">รวมเป็นเงิน</td><td style="text-align:right;font-weight:bold;">${money(amount)}</td></tr>
                    <tr><td colspan="3" style="text-align:center;background:#eef2ff;font-weight:bold;">( ${bahtText(amount)} )</td></tr>
                </tbody>
            </table>
            <div style="font-size:13px;margin-top:6px;">ชำระโดย:${box(opt.method === 'cash')}เงินสด${box(opt.method === 'transfer')}โอนเงิน / พร้อมเพย์</div>
            <div style="display:flex;justify-content:flex-end;margin-top:14px;font-size:13px;line-height:1.7;">
                <div style="width:50%;text-align:center;">(ลงชื่อ)....................................................ผู้รับเงิน<br>(${receiver})</div>
            </div>
        </div>`;
    }

    // ---------- พิมพ์ ----------
    function ensurePrintSetup() {
        if (document.getElementById('sprStyle')) return;
        const st = document.createElement('style');
        st.id = 'sprStyle';
        st.textContent = `
            #sprArea { display: none; }
            .spr-receipt { box-sizing: border-box; height: 136mm; padding: 6mm 4mm 0; font-family: 'Sarabun', sans-serif; color: #000; overflow: hidden; }
            .spr-cut { border-top: 1px dashed #888; text-align: center; font-size: 9px; color: #888; line-height: 1; height: 0; }
            .spr-page { page-break-after: always; }
            .spr-page:last-child { page-break-after: auto; }
            .spr-table { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 6px; }
            .spr-table th, .spr-table td { border: 1px solid #000; padding: 4px 6px; vertical-align: middle; }
            .spr-table th { background: #e0e7ff; text-align: center; }
            @media print {
                body.spr-printing { background: #fff !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
                body.spr-printing > *:not(#sprArea) { display: none !important; }
                body.spr-printing #sprArea { display: block !important; }
            }`;
        document.head.appendChild(st);
        const area = document.createElement('div');
        area.id = 'sprArea';
        document.body.appendChild(area);
    }

    function runPrint(receipts) {
        ensurePrintSetup();
        let html = '';
        for (let i = 0; i < receipts.length; i += 2) {
            html += `<div class="spr-page">${receipts[i]}${receipts[i + 1] ? `<div class="spr-cut">✂ - - - - - - - - - - ตัดตามรอยประ - - - - - - - - - -</div>${receipts[i + 1]}` : ''}</div>`;
        }
        // กำหนดกระดาษ A4 แนวตั้งเฉพาะตอนพิมพ์ใบเสร็จ
        let pageStyle = document.getElementById('sprPageStyle');
        if (!pageStyle) { pageStyle = document.createElement('style'); pageStyle.id = 'sprPageStyle'; document.head.appendChild(pageStyle); }
        pageStyle.textContent = '@page { size: A4 portrait; margin: 8mm 10mm; }';

        const area = document.getElementById('sprArea');
        area.innerHTML = html;
        document.body.classList.add('spr-printing');
        let done = false;
        const cleanup = () => {
            if (done) return; done = true;
            document.body.classList.remove('spr-printing');
            area.innerHTML = '';
            pageStyle.textContent = '';
            window.removeEventListener('afterprint', cleanup);
        };
        window.addEventListener('afterprint', cleanup);
        setTimeout(() => { window.print(); setTimeout(cleanup, 1000); }, 300);
    }

    const receiverName = () => sessionStorage.getItem('spUserName') || '';
    const defaultMethod = s => (s.SlipUrl && String(s.SlipUrl).trim() !== '' && s.SlipUrl !== '-') ? 'transfer' : '';
    const apiUrl = () => window.SP_SCRIPT_URL || (typeof scriptURL !== 'undefined' ? scriptURL : '');
    const methodLabel = m => m === 'cash' ? 'เงินสด' : m === 'transfer' ? 'โอนเงิน / พร้อมเพย์' : 'ไม่ระบุ';
    const NEED_UPDATE_MSG = 'ระบบหลังบ้านยังไม่รองรับเลขที่ใบเสร็จแบบรันต่อเนื่อง กรุณาอัปเดต Apps Script (Code.gs) และ Deploy เวอร์ชันใหม่ก่อน';

    function apiError(d) {
        const msg = (d && (d.msg || d.message)) || 'ไม่ทราบสาเหตุ';
        return /Invalid Action/i.test(msg) ? NEED_UPDATE_MSG : msg;
    }

    // ดึงทะเบียนใบเสร็จทั้งหมด → Map(คีย์ → ใบเสร็จ)
    async function loadIssued() {
        const res = await fetch(apiUrl() + '?action=getSpecialReceipts');
        const d = await res.json();
        if (!d || d.status !== 'success') throw new Error(apiError(d));
        const map = new Map();
        (d.data || []).forEach(r => map.set(receiptKey({ StudentId: r.StudentId, TimeSlot: r.TimeSlot, PaymentMonth: r.PaymentMonth }), r));
        return map;
    }

    // ขอเลขที่ใบเสร็จจาก Apps Script (รายการที่เคยออกแล้วจะได้ใบเดิมกลับมา)
    async function issue(list, optFor) {
        const items = list.map(s => {
            const o = optFor(s);
            const pd = payDateOf(s);
            return {
                studentId: s.StudentId, fullName: s.FullName, timeSlot: s.TimeSlot, paymentMonth: monthOf(s),
                amount: o.amount, method: o.method, receiver: o.receiver, paymentDate: pd ? thaiDate(pd) : ''
            };
        });
        const res = await fetch(apiUrl(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: 'action=issueSpecialReceipts&data=' + encodeURIComponent(JSON.stringify({ items }))
        });
        const d = await res.json();
        if (!d || d.status !== 'success' || !Array.isArray(d.data) || d.data.length !== list.length) throw new Error(apiError(d));
        return d.data;
    }

    const recordOpt = (r, copyLabel) => ({
        receiptNo: r.ReceiptNo, amount: Number(r.Amount) || 0, method: r.Method || '', receiver: r.Receiver || '', copyLabel
    });

    // ใบเสร็จรายคน: ยืนยันยอดเงิน วิธีชำระ → ขอเลขที่ → พิมพ์ ต้นฉบับ + สำเนา
    async function openSingle(s) {
        if (!s) return;
        if (s.PaymentStatus !== 'ชำระแล้ว') {
            const ok = await Swal.fire({ icon: 'warning', title: 'ยังไม่ได้บันทึกว่าชำระแล้ว', text: 'ต้องการออกใบเสร็จให้รายการนี้ต่อหรือไม่?', showCancelButton: true, confirmButtonText: 'ออกใบเสร็จ', cancelButtonText: 'ยกเลิก' });
            if (!ok.isConfirmed) return;
        }

        Swal.fire({ title: 'กำลังตรวจสอบทะเบียนใบเสร็จ...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
        let old;
        try { old = (await loadIssued()).get(receiptKey(s)); }
        catch (e) { Swal.fire('ออกใบเสร็จไม่ได้', e.message, 'error'); return; }

        const method = defaultMethod(s) || 'cash';
        const head = `<p class="mb-2"><b>${esc(s.FullName)}</b><br><small class="text-muted">${esc(fixSlot(s.TimeSlot) || '-')} | ประจำเดือน ${esc(monthOf(s) || '-')}</small></p>`;
        const html = old
            ? `<div class="text-start" style="font-size:15px;">${head}
                <div class="alert alert-info py-2 mb-0">
                    <i class="fas fa-info-circle"></i> ออกใบเสร็จรายการนี้ไปแล้ว จะพิมพ์ซ้ำใบเดิม<br>
                    เลขที่ <b>${esc(old.ReceiptNo)}</b> (ออกเมื่อ ${esc(old.IssuedAt || '-')})<br>
                    จำนวนเงิน <b>${money(old.Amount)}</b> บาท | ชำระโดย ${methodLabel(old.Method)}
                </div></div>`
            : `<div class="text-start" style="font-size:15px;">${head}
                <p class="mb-2 small text-muted"><i class="fas fa-hashtag"></i> เลขที่ใบเสร็จจะออกให้อัตโนมัติ (รันต่อเนื่อง) เมื่อกดพิมพ์</p>
                <label class="form-label fw-bold mb-1">จำนวนเงิน (บาท)</label>
                <input id="sprAmount" type="number" min="0" step="1" class="form-control mb-3" value="${priceOf(s.TimeSlot)}">
                <label class="form-label fw-bold mb-1">ชำระโดย</label>
                <select id="sprMethod" class="form-select mb-3">
                    <option value="cash" ${method === 'cash' ? 'selected' : ''}>เงินสด</option>
                    <option value="transfer" ${method === 'transfer' ? 'selected' : ''}>โอนเงิน / พร้อมเพย์</option>
                </select>
                <label class="form-label fw-bold mb-1">ชื่อผู้รับเงิน</label>
                <input id="sprReceiver" type="text" class="form-control" value="${esc(receiverName())}" placeholder="เว้นว่างเพื่อเขียนด้วยมือ">
            </div>`;

        const r = await Swal.fire({
            title: '<i class="fas fa-receipt"></i> ' + (old ? 'พิมพ์ใบเสร็จซ้ำ' : 'ออกใบเสร็จ'),
            html,
            showCancelButton: true,
            confirmButtonText: '<i class="fas fa-print"></i> ' + (old ? 'พิมพ์ซ้ำ' : 'ออกเลขที่และพิมพ์'),
            cancelButtonText: 'ยกเลิก',
            confirmButtonColor: '#4f46e5',
            focusConfirm: false,
            showLoaderOnConfirm: true,
            allowOutsideClick: () => !Swal.isLoading(),
            preConfirm: async () => {
                let opt = {};
                if (!old) {
                    const amount = parseFloat(document.getElementById('sprAmount').value);
                    if (isNaN(amount) || amount <= 0) { Swal.showValidationMessage('กรุณาใส่จำนวนเงินให้ถูกต้อง'); return false; }
                    opt = { amount, method: document.getElementById('sprMethod').value, receiver: document.getElementById('sprReceiver').value.trim() };
                }
                try { return (await issue([s], () => opt))[0]; }
                catch (e) { Swal.showValidationMessage(e.message); return false; }
            }
        });
        if (!r.isConfirmed || !r.value) return;
        const rec = r.value;
        runPrint([receiptHtml(s, recordOpt(rec, 'ต้นฉบับ')), receiptHtml(s, recordOpt(rec, 'สำเนา'))]);
    }

    // ใบเสร็จหลายคน (ต้นฉบับ) หน้าละ 2 ใบ: ออกเลขที่ให้รายการใหม่ ยอดเงินตามรอบเวลา, รายการเดิมพิมพ์ซ้ำ
    async function printMany(list) {
        if (!list || !list.length) return;
        const receiver = receiverName();
        Swal.fire({ title: 'กำลังออกเลขที่ใบเสร็จ...', text: `${list.length} รายการ`, allowOutsideClick: false, didOpen: () => Swal.showLoading() });
        let recs;
        try { recs = await issue(list, s => ({ amount: priceOf(s.TimeSlot), method: defaultMethod(s), receiver })); }
        catch (e) { Swal.fire('ออกใบเสร็จไม่ได้', e.message, 'error'); return; }
        const fresh = recs.filter(r => !r.reprint).length;
        await Swal.fire({
            icon: 'success', title: 'พร้อมพิมพ์ ' + recs.length + ' ใบ',
            html: `ออกเลขที่ใหม่ <b>${fresh}</b> ใบ | พิมพ์ซ้ำใบเดิม <b>${recs.length - fresh}</b> ใบ`,
            confirmButtonText: '<i class="fas fa-print"></i> พิมพ์', confirmButtonColor: '#4f46e5'
        });
        runPrint(list.map((s, i) => receiptHtml(s, recordOpt(recs[i], 'ต้นฉบับ'))));
    }

    // โหลดชื่อ/โลโก้ศูนย์จากหน้าตั้งค่า
    if (apiUrl()) {
        fetch(apiUrl() + '?action=getSettings').then(r => r.json()).then(d => {
            const st = (d && d.data) || {};
            if (st.SchoolName) schoolName = st.SchoolName;
            if (st.SchoolLogo) schoolLogo = String(st.SchoolLogo).replace(/'/g, '');
        }).catch(() => {});
    }

    window.SPReceipt = { openSingle, printMany, bahtText, priceOf };
})();
