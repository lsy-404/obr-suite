const IMPORTANT_NOTES: Record<"zh" | "en", string> = {
  zh: `
    <h3>把角色交给玩家</h3>
    <p>右键角色，在「归属」里选玩家。玩家只能移动和操作自己的角色，主持人可以操作全部。</p>
    <ul class="benefit-list">
      <li><span class="benefit-tag">投骰</span>在准备阶段为自己的角色投先攻</li>
      <li><span class="benefit-tag">改值</span>编辑自己角色的先攻值和加值</li>
      <li><span class="benefit-tag">回合</span>轮到自己时点绿色「结束回合」</li>
    </ul>
  `,
  en: `
    <h3>Hand a character to a player</h3>
    <p>Right-click the character and pick the player under 归属. Players move and control only their own characters; the GM controls everything.</p>
    <ul class="benefit-list">
      <li><span class="benefit-tag">Roll</span>Roll initiative for their own characters during prep</li>
      <li><span class="benefit-tag">Edit</span>Edit their own initiative and modifier</li>
      <li><span class="benefit-tag">End Turn</span>Click the green "End Turn" button on their turn</li>
    </ul>
  `,
};

export function renderAnnouncementImportant(language: "zh" | "en"): string {
  const title = language === "zh" ? "关于设置玩家单独权限的重要说明" : "Important: setting player Owner permissions";
  const poster=language === "zh" ? `<section class="announcement-cloud-poster" style="padding:16px 10px;border:2px solid #595959;background:#ededeb;color:#343532"><strong style="display:block;font-size:clamp(22px,4vw,36px);line-height:1.3">若有bug请发送到邮箱！</strong><p style="font-size:13px;margin:8px 0 0">每天中午都会处理邮件和issue！你的反馈能让该项目真的变得更好！</p></section>` : `<section style="padding:16px;border:2px solid #595959"><strong style="font-size:28px">If you find a bug, email us!</strong><p><a href="https://dnd.center/card/?intro=0" target="_blank" rel="noopener">Open the standalone card app</a>. Owlbear cards continue to use room storage.</p></section>`;
  return `${poster}<details class="announcement-important"><summary>${title}</summary>${IMPORTANT_NOTES[language]}</details>`;
}
