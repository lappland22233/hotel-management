<script setup lang="ts">
/**
 * 员工入口（后台）认证页外壳布局。
 *
 * 左侧品牌区：复古旅店风格的门牌、酒店员工插画与「酒馆管理系统 / 员工工作台 / 仅供授权员工使用」文案，
 * 既做品牌展示，也明确提示这是内部员工入口而非顾客自助页面；
 * 右侧表单区：承载登录 / 注册等表单（默认插槽），底部「登录相关入口」由 links 插槽提供。
 * 桌面端左右分栏、左侧品牌区吸附视口；窄屏（≤900px）折叠为顶部品牌条 + 表单，保证手机可用。
 */
// 组件 props：title 为主标题，hint 为标题下说明，titleId 供 section 的 aria-labelledby 关联
defineProps<{ title: string; hint: string; titleId: string }>()
</script>

<template>
  <main class="staff-access">
    <!-- 左侧品牌区：语义上是与表单并列的补充信息（aside），aria-label 说明该区域是酒馆管理系统介绍 -->
    <aside class="brand" aria-label="酒馆管理系统">
      <!-- 品牌标识方块：内嵌拱门图标做「门牌」装饰，alt 置空因为纯装饰 -->
      <div class="brand-mark"><img src="../assets/arch.svg" alt="" /></div>
      <!-- 酒店员工插画：进入员工入口时的氛围图，alt 描述画面内容供读屏用户理解 -->
      <img class="art" src="../assets/hotel.png" alt="伊德菲尔特酒店的员工们" />
      <!-- 品牌文案区：系统名、用途说明与权限提示，层级从大到小 -->
      <div class="brand-copy">
        <!-- 系统名称：品牌区主视觉文字 -->
        <p class="brand-name">酒馆管理系统</p>
        <!-- 用途说明：告诉员工这里是工作台入口 -->
        <p>员工工作台</p>
        <!-- 权限提示：强调非公开入口，避免顾客误入 -->
        <p class="brand-note">仅供授权员工使用</p>
      </div>
    </aside>
    <!-- 右侧表单区：把表单卡片在剩余空间内水平垂直居中 -->
    <div class="form-area">
      <!-- 表单卡片：aria-labelledby 指向内部 h1，使读屏能播报当前页面名称（登录/注册等） -->
      <section class="surface-card login-card" :aria-labelledby="titleId">
        <!-- 卡片头部：主标题 + 说明文案 -->
        <header>
          <!-- 页面主标题：id 由父组件传入，与 section 的 aria-labelledby 对应 -->
          <h1 :id="titleId">{{ title }}</h1>
          <!-- 标题下的说明：解释该页用途（如「请使用酒店分配的员工账号和密码登录」） -->
          <p>{{ hint }}</p>
        </header>
        <!-- 默认插槽：各认证页塞入自己的表单主体 -->
        <slot />
        <!-- 底部导航区：aria-label 标明这是登录相关入口集合，便于读屏定位 -->
        <nav class="links" aria-label="登录相关入口">
          <!-- 具名插槽 links：由页面提供「忘记密码 / 使用邀请码注册 / 返回登录」等链接 -->
          <slot name="links" />
        </nav>
      </section>
    </div>
  </main>
</template>

<style scoped>
/* 外层栅格：左品牌区约 43%、右表单区约 57%，表单列最小 544px 以免输入框过窄；高度铺满视口 */
.staff-access {
  display: grid;
  grid-template-columns: minmax(0, 77fr) minmax(544px, 103fr);
  min-height: 100vh;
  min-height: 100dvh;
  line-height: 1.5;
}

/* 左侧品牌区：深棕底色白字；sticky 让滚动表单时品牌区保持可见，overflow:hidden 裁掉模糊底图溢出 */
.brand {
  position: sticky;
  top: 0;
  height: 100vh;
  height: 100dvh;
  min-height: 540px;
  isolation: isolate;
  overflow: hidden;
  color: #efe0cc;
  background: #24191e;
  font-size: var(--font-size-body);
  font-weight: 500;
  /* 品牌区内部统一的左右缩进量：随宽度自适应，最大 72px */
  --indent: min(9.09%, 72px);
}

/* 品牌区背景层：把酒店插画放大并重度模糊做成氛围底纹，z-index:-1 压在真实内容之下 */
.brand::before {
  position: absolute;
  inset: -80px;
  z-index: -1;
  background: url('../assets/hotel.png') center / cover;
  opacity: 0.33;
  filter: blur(36px);
  content: '';
}

/* 门牌标识：绝对定位在品牌区左上角，细金边 + 半透明底形成复古铜牌质感 */
.brand-mark {
  display: grid;
  place-items: center;
  position: absolute;
  left: var(--indent);
  top: 5.78%;
  width: 56px;
  height: 56px;
  border: 1px solid #f7e9d34d;
  background: #241910a1;
  border-radius: var(--radius-container);
}

/* 员工插画：定位在品牌区中部并水平居中，宽度同时受容器与视口高度限制，避免高屏时过大 */
.art {
  position: absolute;
  top: 43.7%;
  left: 50%;
  width: min(100%, 68.44vh);
  transform: translate(-50%, -50%);
  box-shadow: 0 8px 28px #16090945;
}

/* 品牌文案区：贴底排布（下边距 3.22%），左右缩进与门牌对齐 */
.brand-copy {
  position: absolute;
  inset: auto var(--indent) 3.22%;
}

/* 文案区上方的金色短横线：作为标题的装饰引线，用伪元素避免多余标签 */
.brand-copy::before {
  display: block;
  width: 40px;
  height: 2px;
  background: #ddb482;
  margin-bottom: min(2vh, 18px);
  content: '';
}

/* 系统名称：衬线字体 + 大号字，字号同时受宽度与高度约束，形成品牌标题层级 */
.brand-name {
  margin-bottom: min(2.22vh, 20px);
  color: #fffaf0;
  font:
    bold min(3.61vw, 5.78vh, 64px) / 1.385 'Noto Serif SC',
    'Songti SC',
    SimSun,
    serif;
  letter-spacing: 0.01em;
}

/* 权限提示：与上方文案用细金线分隔，字号更小、颜色更淡，起弱化提醒作用 */
.brand-note {
  margin-top: min(2.67vh, 24px);
  padding-top: min(2.33vh, 21px);
  border-top: 1px solid #fae5c54a;
  font-size: var(--font-size-body-sm);
  font-weight: 400;
}

/* 右侧表单区：栅格居中，使卡片在任意窗口尺寸下都位于视觉中心 */
.form-area {
  display: grid;
  place-items: center;
  padding: 32px;
}

/* 登录/注册卡片：限宽 480px 纵向排布；用 outline 而非 border 画描边，不影响尺寸计算 */
.login-card {
  display: grid;
  gap: var(--space-6);
  width: min(100%, 480px);
  min-width: 0;
  padding: var(--space-8);
  border: 0;
  outline: 1px solid #e2e8f0;
  box-shadow: 0 12px 32px #10213d12;
  /* 覆盖 Element Plus 局部 token：加深输入框描边与占位符颜色，提升可读性 */
  --el-border-color: #aab5c4;
  --el-text-color-placeholder: #64748b;
}

/* 卡片内主标题：统一标题字号与行高，并留出与说明文案的间距 */
h1 {
  font-size: var(--font-size-title);
  line-height: 36px;
  margin-bottom: var(--space-2);
}

/* 卡片头部的说明文字：使用 Element Plus 常规文字色，弱于标题强于占位符 */
header p {
  color: var(--el-text-color-regular);
}

/* 表单容器：把各表单项改为纵向栅格排布，用 gap 统一字段间距 */
.login-card :deep(.el-form) {
  display: grid;
  gap: var(--space-4);
}

/* 表单项改为块级：让标签独占一行（与 label-position="top" 对应），并清掉默认下边距 */
.login-card :deep(.el-form-item) {
  display: block;
  margin-bottom: 0;
}

/* 表单标签：左对齐、常规字重偏中等，与输入框保持 8px 级间距 */
.login-card :deep(.el-form-item__label) {
  color: var(--color-text);
  line-height: 21px;
  height: auto;
  margin: 0 0 var(--space-2);
  font-weight: 500;
}

/* 校验错误文案：改为文档流内显示（而非绝对定位），避免长中文提示与下一字段重叠 */
.login-card :deep(.el-form-item__error) {
  position: static;
  width: 100%;
  padding-top: var(--space-1);
  line-height: 18px;
}

/* 输入框与下拉框外壳：统一 48px 高度与圆角，保证触控友好且各控件高度一致 */
.login-card :deep(.el-input__wrapper),
.login-card :deep(.el-select__wrapper) {
  min-height: 48px;
  padding: 0 var(--space-4);
  border-radius: var(--radius-container);
}

/* 提交按钮：撑满卡片宽度并与输入框同高，方便直接点击 */
.login-card :deep(.el-button[type='submit']) {
  width: 100%;
  height: 48px;
}

/* 底部链接区：两端对齐并允许换行，链接高度 36px 以满足触控最小热区 */
.links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  min-height: 36px;
  gap: var(--space-2);
  color: var(--el-text-color-regular);
}

/* 链接样式：改为 inline-flex 撑出 36px 高度，并加一点左右内边距扩大点击范围 */
.links :deep(a) {
  display: inline-flex;
  align-items: center;
  min-height: 36px;
  padding-inline: var(--space-1);
  font-weight: 500;
}

/* 视口高度较矮（如笔记本半屏）时压缩品牌区的装饰尺寸，防止文案与插画互相挤压 */
@media (max-height: 760px) {
  /* 门牌缩小并上移，给插画让出更多纵向空间 */
  .brand-mark {
    top: 4%;
    width: 48px;
    height: 48px;
  }
  /* 插画略上移并缩小，避免与底部文案重叠 */
  .art {
    top: 41%;
    width: min(100%, 62vh);
  }
  /* 权限提示的上下留白收紧 */
  .brand-note {
    margin-top: 12px;
    padding-top: 12px;
  }
  /* 标题与金色引线间距同步收紧 */
  .brand-name,
  .brand-copy::before {
    margin-bottom: 8px;
  }
}

/* 窄屏（平板竖屏 / 手机）：放弃左右分栏，改为顶部品牌条 + 下方表单，避免表单被压缩到不可用 */
@media (max-width: 900px) {
  /* 整体改为纵向弹性布局 */
  .staff-access {
    display: flex;
    flex-direction: column;
  }
  /* 品牌区退化为高度自适应的横向条：取消吸附定位，内容水平居中 */
  .brand {
    position: relative;
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 16px;
    min-height: 0;
    height: auto;
    padding: 20px 16px;
  }
  /* 门牌与文案回到普通文档流，参与横向排列 */
  .brand-mark,
  .brand-copy {
    position: static;
  }
  /* 文案整体缩小，避免在窄条中换行拥挤 */
  .brand-copy {
    font-size: 12px;
  }
  /* 系统名缩小并去掉下边距，让品牌条更紧凑 */
  .brand-name {
    font-size: 24px;
    margin-bottom: 0;
  }
  /* 窄屏隐藏权限提示、金色引线与插画等装饰，只保留品牌名 */
  .brand-note,
  .brand-copy::before,
  .art {
    display: none;
  }
  /* 表单区占满剩余高度，使其中的卡片保持垂直居中 */
  .form-area {
    flex: 1;
    padding: 24px 16px;
  }
  /* 卡片内边距随视口宽度缩放，小屏不浪费横向空间 */
  .login-card {
    padding: clamp(16px, 5vw, 32px);
  }
}

/* 超小屏（≤480px）：输入框字号提到 16px，规避 iOS Safari 聚焦时自动放大页面 */
@media (max-width: 480px) {
  /* 只放大输入内容字号，不影响标签与按钮 */
  .login-card :deep(.el-input__inner) {
    font-size: 16px;
  }
}
</style>
